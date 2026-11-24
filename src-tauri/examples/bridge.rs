//! Serves the app's database commands over stdin and stdout for the interface's integration
//! tests; see src/bridge.rs.

fn main() {
    atomiq_studio_lib::bridge::serve();
}
