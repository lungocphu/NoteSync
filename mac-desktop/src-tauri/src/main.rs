#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.iter().any(|a| a == "--mcp-server") {
        mac_desktop_lib::run_mcp_server(&args);
        return;
    }
    mac_desktop_lib::run()
}
