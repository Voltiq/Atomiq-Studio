//! Atomiq addition: `sql_variant` values. Each value carries its own base
//! type and properties (MS-TDS 2.2.5.5.4), so it is read whole and then
//! interpreted as that type.

use std::borrow::Cow;

use byteorder::{ByteOrder, LittleEndian};
use futures_util::io::AsyncReadExt;
use uuid::Uuid;

use crate::{
    error::Error,
    sql_read_bytes::SqlReadBytes,
    tds::{codec::guid, numeric::Numeric, Collation},
    ColumnData,
};

#[cfg(feature = "tds73")]
use crate::tds::time::{Date, DateTime2, DateTimeOffset, Time};
use crate::tds::time::{DateTime, SmallDateTime};

pub(crate) async fn decode<R>(src: &mut R) -> crate::Result<ColumnData<'static>>
where
    R: SqlReadBytes + Unpin,
{
    let len = src.read_u32_le().await? as usize;
    if len == 0 {
        return Ok(ColumnData::String(None));
    }
    let mut buf = vec![0u8; len];
    src.read_exact(&mut buf).await?;
    interpret(&buf)
}

fn short(what: &str) -> Error {
    Error::Protocol(format!("sql_variant: {what} value is too short").into())
}

/// Little-endian unsigned integer of up to 8 bytes.
fn uint(bytes: &[u8]) -> u64 {
    bytes.iter().rev().fold(0u64, |acc, b| (acc << 8) | *b as u64)
}

pub(crate) fn interpret(buf: &[u8]) -> crate::Result<ColumnData<'static>> {
    if buf.len() < 2 {
        return Err(short("a"));
    }
    let base = buf[0];
    let prop_len = buf[1] as usize;
    if buf.len() < 2 + prop_len {
        return Err(short("a"));
    }
    let props = &buf[2..2 + prop_len];
    let data = &buf[2 + prop_len..];
    let need = |n: usize, what: &str| if data.len() < n { Err(short(what)) } else { Ok(()) };

    let value = match base {
        0x30 => {
            need(1, "tinyint")?;
            ColumnData::U8(Some(data[0]))
        }
        0x34 => {
            need(2, "smallint")?;
            ColumnData::I16(Some(LittleEndian::read_i16(data)))
        }
        0x38 => {
            need(4, "int")?;
            ColumnData::I32(Some(LittleEndian::read_i32(data)))
        }
        0x7F => {
            need(8, "bigint")?;
            ColumnData::I64(Some(LittleEndian::read_i64(data)))
        }
        0x32 => {
            need(1, "bit")?;
            ColumnData::Bit(Some(data[0] != 0))
        }
        0x3B => {
            need(4, "real")?;
            ColumnData::F32(Some(LittleEndian::read_f32(data)))
        }
        0x3E => {
            need(8, "float")?;
            ColumnData::F64(Some(LittleEndian::read_f64(data)))
        }
        // money: high 4 bytes first, in ten-thousandths
        0x3C => {
            need(8, "money")?;
            let high = LittleEndian::read_i32(&data[0..4]) as i64;
            let low = LittleEndian::read_u32(&data[4..8]) as i64;
            ColumnData::F64(Some(((high << 32) | low) as f64 / 10_000.0))
        }
        0x7A => {
            need(4, "smallmoney")?;
            ColumnData::F64(Some(LittleEndian::read_i32(data) as f64 / 10_000.0))
        }
        0x3D => {
            need(8, "datetime")?;
            ColumnData::DateTime(Some(DateTime::new(
                LittleEndian::read_i32(&data[0..4]),
                LittleEndian::read_u32(&data[4..8]),
            )))
        }
        0x3A => {
            need(4, "smalldatetime")?;
            ColumnData::SmallDateTime(Some(SmallDateTime::new(
                LittleEndian::read_u16(&data[0..2]),
                LittleEndian::read_u16(&data[2..4]),
            )))
        }
        0x24 => {
            need(16, "uniqueidentifier")?;
            let mut bytes = [0u8; 16];
            bytes.copy_from_slice(&data[..16]);
            guid::reorder_bytes(&mut bytes);
            ColumnData::Guid(Some(Uuid::from_bytes(bytes)))
        }
        // decimal / numeric: precision and scale, then a sign byte and the magnitude
        0x6A | 0x6C => {
            if props.len() < 2 {
                return Err(short("decimal"));
            }
            let scale = props[1];
            need(1, "decimal")?;
            let positive = data[0] == 1;
            let magnitude = data[1..]
                .iter()
                .rev()
                .fold(0i128, |acc, b| (acc << 8) | *b as i128);
            let value = if positive { magnitude } else { -magnitude };
            ColumnData::Numeric(Some(Numeric::new_with_scale(value, scale)))
        }
        // varchar / char: collation (5 bytes) and max length in the properties
        0xA7 | 0xAF => {
            if props.len() < 5 {
                return Err(short("varchar"));
            }
            let collation = Collation::new(LittleEndian::read_u32(&props[0..4]), props[4]);
            let text = collation
                .encoding()?
                .decode_without_bom_handling_and_without_replacement(data)
                .ok_or_else(|| Error::Encoding("invalid sequence".into()))?
                .to_string();
            ColumnData::String(Some(Cow::Owned(text)))
        }
        0xE7 | 0xEF => {
            let units: Vec<u16> = data.chunks_exact(2).map(LittleEndian::read_u16).collect();
            ColumnData::String(Some(Cow::Owned(String::from_utf16(&units)?)))
        }
        0xA5 | 0xAD => ColumnData::Binary(Some(Cow::Owned(data.to_vec()))),
        #[cfg(feature = "tds73")]
        0x28 => {
            need(3, "date")?;
            ColumnData::Date(Some(Date::new(uint(&data[0..3]) as u32)))
        }
        #[cfg(feature = "tds73")]
        0x29 | 0x2A | 0x2B => {
            let scale = props.first().copied().unwrap_or(7);
            let time_len = match scale {
                0..=2 => 3,
                3..=4 => 4,
                _ => 5,
            };
            need(time_len, "time")?;
            let time = Time::new(uint(&data[0..time_len]), scale);
            match base {
                0x29 => ColumnData::Time(Some(time)),
                _ => {
                    need(time_len + 3, "datetime2")?;
                    let date = Date::new(uint(&data[time_len..time_len + 3]) as u32);
                    let dt2 = DateTime2::new(date, time);
                    if base == 0x2A {
                        ColumnData::DateTime2(Some(dt2))
                    } else {
                        need(time_len + 5, "datetimeoffset")?;
                        let offset = LittleEndian::read_i16(&data[time_len + 3..time_len + 5]);
                        ColumnData::DateTimeOffset(Some(DateTimeOffset::new(dt2, offset)))
                    }
                }
            }
        }
        other => {
            return Err(Error::Protocol(
                format!("sql_variant: base type 0x{other:02X} is not supported").into(),
            ))
        }
    };
    Ok(value)
}
