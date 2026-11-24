//! The app's database commands without a window, for the interface's integration tests
//! (`npm run test:integration`). The `bridge` example runs [`serve`]; the tests start it and
//! send it what the interface would send Tauri.
//!
//! One request per line on stdin, `{"id": 1, "cmd": "db_run", "args": {...}}`, with the
//! arguments named as the interface names them (camelCase). One answer per line on stdout,
//! `{"id": 1, "ok": true, "value": ...}` or `{"id": 1, "ok": false, "error": "..."}`, in the
//! order they finish: requests run side by side, as they do in the app.

use std::io::{BufRead, Write};
use std::sync::{Arc, Mutex};

use serde::de::DeserializeOwned;
use serde_json::{json, Value};

use crate::session::*;

fn arg<T: DeserializeOwned>(args: &Value, name: &str) -> Result<T, String> {
    serde_json::from_value(args.get(name).cloned().unwrap_or(Value::Null)).map_err(|e| format!("Bad argument {name}: {e}"))
}

fn out<T: serde::Serialize>(v: T) -> Result<Value, String> {
    serde_json::to_value(v).map_err(|e| e.to_string())
}

async fn call(cmd: &str, a: &Value) -> Result<Value, String> {
    match cmd {
        "db_connect" => out(db_connect(arg(a, "config")?).await?),
        "db_test" => out(db_test(arg(a, "config")?).await?),
        "db_disconnect" => out(db_disconnect(arg(a, "sessionId")?).await?),
        "db_disconnect_all" => out(db_disconnect_all().await?),
        "db_release" => out(db_release(arg(a, "sessionId")?, arg(a, "pin")?).await?),
        "db_run" => out(
            db_run(arg(a, "sessionId")?, arg(a, "target")?, arg(a, "statements")?, arg(a, "options")?, arg(a, "queryId")?).await?,
        ),
        "db_cancel" => out(db_cancel(arg(a, "sessionId")?, arg(a, "queryId")?).await?),
        _ => Err(format!("The test bridge doesn't handle {cmd}")),
    }
}

/// Answers requests until stdin closes, then closes every session.
pub fn serve() {
    let stdout = Arc::new(Mutex::new(std::io::stdout()));
    for line in std::io::stdin().lock().lines() {
        let Ok(line) = line else { break };
        if line.trim().is_empty() {
            continue;
        }
        let req: Value = match serde_json::from_str(&line) {
            Ok(v) => v,
            Err(e) => {
                eprintln!("bridge: not a request: {e}");
                continue;
            }
        };
        let stdout = stdout.clone();
        tauri::async_runtime::spawn(async move {
            let cmd = req["cmd"].as_str().unwrap_or_default();
            let answer = match call(cmd, &req["args"]).await {
                Ok(value) => json!({ "id": req["id"], "ok": true, "value": value }),
                Err(error) => json!({ "id": req["id"], "ok": false, "error": error }),
            };
            let mut o = stdout.lock().unwrap();
            let _ = writeln!(o, "{answer}");
            let _ = o.flush();
        });
    }
    let _ = tauri::async_runtime::block_on(db_disconnect_all());
}
