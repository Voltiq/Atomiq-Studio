//! Streams query results to a file as CSV, TSV, JSON or SQL INSERTs.

use std::fs::{File, OpenOptions};
use std::io::{BufWriter, Write};

use serde::Deserialize;

use crate::model::*;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Format {
    Csv,
    Tsv,
    Json,
    Sql,
}

fn yes() -> bool {
    true
}

fn default_batch() -> usize {
    100
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportOptions {
    pub format: Format,
    pub path: String,
    /// Add to the end of the file instead of replacing it.
    #[serde(default)]
    pub append: bool,
    /// Column names as the first CSV/TSV line.
    #[serde(default = "yes")]
    pub header: bool,
    /// Start the file with a UTF-8 byte order mark, which Excel needs.
    #[serde(default)]
    pub bom: bool,
    /// How CSV/TSV writes NULL. Empty by default.
    #[serde(default)]
    pub null_text: String,
    /// Table name for INSERT statements, already quoted for the dialect.
    #[serde(default)]
    pub table: String,
    #[serde(default = "default_batch")]
    pub rows_per_insert: usize,
}

pub struct Writer {
    out: BufWriter<File>,
    opts: ExportOptions,
    family: Family,
    columns: Vec<ColumnMeta>,
    column_list: String,
    rows: u64,
    in_insert: usize,
    started: bool,
}

impl Writer {
    pub fn open(opts: ExportOptions, family: Family) -> Result<Self, String> {
        let file = OpenOptions::new()
            .create(true)
            .write(true)
            .append(opts.append)
            .truncate(!opts.append)
            .open(&opts.path)
            .map_err(|e| format!("Couldn't open {} for writing: {e}", opts.path))?;
        let mut out = BufWriter::with_capacity(256 * 1024, file);
        if opts.bom && !opts.append {
            out.write_all(b"\xEF\xBB\xBF").map_err(io)?;
        }
        Ok(Writer {
            out,
            opts,
            family,
            columns: Vec::new(),
            column_list: String::new(),
            rows: 0,
            in_insert: 0,
            started: false,
        })
    }

    pub fn rows(&self) -> u64 {
        self.rows
    }

    pub fn begin(&mut self, columns: &[ColumnMeta]) -> Result<(), String> {
        if self.started {
            return Ok(());
        }
        self.started = true;
        self.columns = columns.to_vec();
        match self.opts.format {
            Format::Csv | Format::Tsv => {
                if self.opts.header {
                    let line: Vec<String> = columns.iter().map(|c| self.delimited(&c.name)).collect();
                    let sep = self.separator();
                    writeln!(self.out, "{}", line.join(sep)).map_err(io)?;
                }
            }
            Format::Json => {
                self.out.write_all(b"[").map_err(io)?;
            }
            Format::Sql => {
                self.column_list = columns
                    .iter()
                    .map(|c| quote_ident(&c.name, self.family))
                    .collect::<Vec<_>>()
                    .join(", ");
            }
        }
        Ok(())
    }

    pub fn row(&mut self, values: &[Val]) -> Result<(), String> {
        self.rows += 1;
        match self.opts.format {
            Format::Csv | Format::Tsv => {
                let fields: Vec<String> = values
                    .iter()
                    .map(|v| match v {
                        Val::Null => self.opts.null_text.clone(),
                        Val::Num(s) | Val::Text(s) => self.delimited(s),
                        Val::Bytes(b) => format!("0x{}", hex(b)),
                    })
                    .collect();
                let sep = self.separator();
                writeln!(self.out, "{}", fields.join(sep)).map_err(io)?;
            }
            Format::Json => {
                let mut object = serde_json::Map::new();
                for (col, v) in self.columns.iter().zip(values) {
                    object.insert(col.name.clone(), json_value(v, col.kind));
                }
                let text = serde_json::to_string(&serde_json::Value::Object(object)).map_err(|e| e.to_string())?;
                let lead = if self.rows == 1 { "\n  " } else { ",\n  " };
                write!(self.out, "{lead}{text}").map_err(io)?;
            }
            Format::Sql => {
                let literals: Vec<String> = values.iter().map(|v| sql_literal(v, self.family)).collect();
                if self.in_insert == 0 {
                    write!(
                        self.out,
                        "INSERT INTO {} ({}) VALUES\n  ({})",
                        self.opts.table,
                        self.column_list,
                        literals.join(", ")
                    )
                    .map_err(io)?;
                } else {
                    write!(self.out, ",\n  ({})", literals.join(", ")).map_err(io)?;
                }
                self.in_insert += 1;
                if self.in_insert >= self.opts.rows_per_insert.max(1) {
                    self.out.write_all(b";\n").map_err(io)?;
                    self.in_insert = 0;
                }
            }
        }
        Ok(())
    }

    pub fn finish(mut self) -> Result<u64, String> {
        match self.opts.format {
            Format::Json => {
                if !self.started {
                    self.out.write_all(b"[").map_err(io)?;
                }
                self.out.write_all(if self.rows == 0 { b"]\n" } else { b"\n]\n" }).map_err(io)?;
            }
            Format::Sql if self.in_insert > 0 => {
                self.out.write_all(b";\n").map_err(io)?;
            }
            _ => {}
        }
        self.out.flush().map_err(io)?;
        Ok(self.rows)
    }

    fn separator(&self) -> &'static str {
        if self.opts.format == Format::Tsv {
            "\t"
        } else {
            ","
        }
    }

    /// RFC 4180 quoting: only when the value needs it.
    fn delimited(&self, value: &str) -> String {
        let sep = if self.opts.format == Format::Tsv { '\t' } else { ',' };
        if value.contains(sep) || value.contains('"') || value.contains('\n') || value.contains('\r') {
            format!("\"{}\"", value.replace('"', "\"\""))
        } else {
            value.to_string()
        }
    }
}

fn io(e: std::io::Error) -> String {
    format!("Couldn't write the file: {e}")
}

fn json_value(v: &Val, kind: Kind) -> serde_json::Value {
    use serde_json::Value as J;
    match v {
        Val::Null => J::Null,
        Val::Num(s) => match serde_json::from_str::<serde_json::Number>(s) {
            Ok(n) => J::Number(n),
            Err(_) => J::String(s.clone()),
        },
        Val::Text(s) => match kind {
            Kind::Bool => match s.as_str() {
                "t" | "true" | "1" => J::Bool(true),
                "f" | "false" | "0" => J::Bool(false),
                _ => J::String(s.clone()),
            },
            Kind::Json => serde_json::from_str(s).unwrap_or_else(|_| J::String(s.clone())),
            _ => J::String(s.clone()),
        },
        Val::Bytes(b) => J::String(format!("0x{}", hex(b))),
    }
}

pub fn quote_ident(name: &str, family: Family) -> String {
    match family {
        Family::Mysql => format!("`{}`", name.replace('`', "``")),
        Family::Mssql => format!("[{}]", name.replace(']', "]]")),
        _ => format!("\"{}\"", name.replace('"', "\"\"")),
    }
}

pub fn sql_literal(v: &Val, family: Family) -> String {
    match v {
        Val::Null => "NULL".into(),
        Val::Num(s) => {
            if s.parse::<f64>().map(|f| f.is_finite()).unwrap_or(false) {
                s.clone()
            } else {
                quote_string(s, family)
            }
        }
        Val::Text(s) => quote_string(s, family),
        Val::Bytes(b) => match family {
            Family::Postgres => format!("'\\x{}'::bytea", hex(b)),
            Family::Mssql => format!("0x{}", hex(b)),
            Family::Duckdb => format!("'{}'::BLOB", b.iter().map(|x| format!("\\x{x:02X}")).collect::<String>()),
            _ => format!("X'{}'", hex(b)),
        },
    }
}

pub fn quote_string(s: &str, family: Family) -> String {
    match family {
        // The same escaping mysqldump uses.
        Family::Mysql => {
            let mut out = String::with_capacity(s.len() + 2);
            out.push('\'');
            for ch in s.chars() {
                match ch {
                    '\\' => out.push_str("\\\\"),
                    '\'' => out.push_str("\\'"),
                    '\0' => out.push_str("\\0"),
                    '\n' => out.push_str("\\n"),
                    '\r' => out.push_str("\\r"),
                    '\x1a' => out.push_str("\\Z"),
                    other => out.push(other),
                }
            }
            out.push('\'');
            out
        }
        // N'' keeps text outside the database's code page.
        Family::Mssql => format!("N'{}'", s.replace('\'', "''")),
        _ => format!("'{}'", s.replace('\'', "''")),
    }
}
