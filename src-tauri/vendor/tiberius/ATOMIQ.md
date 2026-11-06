# Atomiq changes to tiberius 0.12.3

Upstream panics (`todo!()`) on `sql_variant` and CLR user-defined type columns.
SQL Server returns `sql_variant` from `SERVERPROPERTY()`, `CONNECTIONPROPERTY()` and
`sys.extended_properties` (table and column descriptions), so the client must read them.

- `src/tds/codec/column_data/variant.rs` (new): decodes a `sql_variant` value by its base type.
- `src/tds/codec/column_data/var_len.rs`: `SSVariant` and `Udt` values; other unknown types are an error, not a panic.
- `src/tds/codec/type_info.rs`: reads the type info of `SSVariant` and `Udt` (with its UDT_INFO); unknown types are an error.
- `src/tds/codec/token/token_col_metadata.rs`: NULL placeholders for both instead of `todo!()`.
- `src/tds/codec/column_data.rs`: `mod variant`.
- `src/lib.rs`: `#![allow(deprecated)]`, for upstream code newer compilers warn about.
