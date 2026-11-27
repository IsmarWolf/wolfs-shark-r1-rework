mod protocol;

use hidapi::HidApi;
use protocol::*;
use serde::{Deserialize, Serialize};
use std::{
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
    thread,
    time::{Duration, Instant},
};

#[derive(Serialize)]
struct DeviceInfo {
    connection: &'static str,
    product: String,
    /// Battery 10..100 %, only reported over 2.4G.
    battery: Option<u8>,
    asleep: bool,
    /// Active DPI stage (0-based) as last reported by the mouse.
    dpi_stage: Option<u8>,
}

#[derive(Default, Clone, Copy)]
struct Live {
    battery: Option<u8>,
    asleep: bool,
    dpi_stage: Option<u8>,
    /// Set when the mouse confirms a write over 2.4G; cleared before each attempt.
    acked: bool,
}

static LIVE: Mutex<Live> = Mutex::new(Live { battery: None, asleep: false, dpi_stage: None, acked: false });

fn connection_name(pid: u16) -> Option<&'static str> {
    match pid {
        PID_WIRED => Some("Wired"),
        PID_DONGLE => Some("2.4G"),
        _ => None,
    }
}

fn is_ours(d: &hidapi::DeviceInfo) -> bool {
    d.vendor_id() == VID && connection_name(d.product_id()).is_some()
}

fn find_feature_device(api: &HidApi) -> Option<&hidapi::DeviceInfo> {
    api.device_list().find(|d| is_ours(d) && d.usage_page() == FEATURE_USAGE_PAGE)
}

#[tauri::command]
fn device_status() -> Result<Option<DeviceInfo>, String> {
    let api = HidApi::new().map_err(|e| e.to_string())?;
    let live = *LIVE.lock().unwrap();
    Ok(find_feature_device(&api).map(|d| DeviceInfo {
        connection: connection_name(d.product_id()).unwrap(),
        product: d.product_string().unwrap_or("Attack Shark R1").to_string(),
        battery: live.battery.map(|l| l * 10),
        asleep: live.asleep,
        dpi_stage: live.dpi_stage.map(|s| s - 1),
    }))
}

/// Reads the mouse's unsolicited status reports (battery, DPI button presses) for as long as the app runs.
/// They arrive on the usage page 0x000A collection (seen on the 2.4G dongle: `03 10 40 01 09` ≈ twice a second).
fn monitor() {
    loop {
        let opened: Vec<_> = HidApi::new()
            .map(|api| {
                api.device_list()
                    .filter(|d| is_ours(d) && d.usage_page() == STATUS_USAGE_PAGE)
                    .filter_map(|d| d.open_device(&api).ok())
                    .collect()
            })
            .unwrap_or_default();
        if opened.is_empty() {
            *LIVE.lock().unwrap() = Live::default();
        }
        let rescan_at = Instant::now() + Duration::from_secs(10);
        let mut buf = [0u8; 64];
        'read: while Instant::now() < rescan_at && !opened.is_empty() {
            for dev in &opened {
                match dev.read_timeout(&mut buf, 100) {
                    Ok(n) => match parse_status(&buf[..n]) {
                        Some(Status::Battery { level, awake }) => {
                            let mut l = LIVE.lock().unwrap();
                            l.battery = Some(level);
                            l.asleep = !awake;
                        }
                        Some(Status::DpiStage(s)) => LIVE.lock().unwrap().dpi_stage = Some(s),
                        Some(Status::Ack) => LIVE.lock().unwrap().acked = true,
                        None => {}
                    },
                    Err(_) => break 'read, // unplugged: rescan
                }
            }
        }
        thread::sleep(Duration::from_secs(1));
    }
}

/// Sends each command (one or more reports) in order, the way Mouse.exe does (FUN_004134a0):
/// - USB: once; macro chunks 200 ms apart, other reports followed by 500 ms.
/// - 2.4G: the whole command (macro: chunks 0,1,2 in order, last chunk's length byte 0x0c), repeated.
///   Mouse.exe waits 1 s between chunks, but on this mouse that left the macro unsaved; 200 ms chunk gaps
///   stored it. Repeating single chunks back to back once froze the mouse, so chunks never repeat alone.
/// shortcut: the 0x5010 ack never showed up in a capture on this mouse, so it only ends retries early;
/// after 3 attempts we carry on regardless. Find the real ack if 2.4G writes prove flaky.
fn send(commands: Vec<Vec<Vec<u8>>>) -> Result<(), String> {
    let api = HidApi::new().map_err(|e| e.to_string())?;
    let info = find_feature_device(&api).ok_or("Mouse not found. Close the vendor app and check the connection.")?;
    let wireless = info.product_id() == PID_DONGLE;
    let dev = info.open_device(&api).map_err(|e| e.to_string())?;
    for mut cmd in commands {
        let is_macro = cmd[0][0] == 0x09;
        if !wireless {
            for r in &cmd {
                dev.send_feature_report(r).map_err(|e| e.to_string())?;
                thread::sleep(Duration::from_millis(if is_macro { 200 } else { 500 }));
            }
            continue;
        }
        if is_macro {
            cmd[2][1] = 0x0c;
        }
        for _ in 0..3 {
            LIVE.lock().unwrap().acked = false;
            for r in &cmd {
                dev.send_feature_report(r).map_err(|e| e.to_string())?;
                thread::sleep(Duration::from_millis(if is_macro { 200 } else { 500 }));
            }
            if is_macro {
                thread::sleep(Duration::from_millis(500)); // let it finish writing before the next pass
            }
            if LIVE.lock().unwrap().acked {
                break;
            }
        }
    }
    Ok(())
}

async fn send_blocking(commands: Vec<Vec<Vec<u8>>>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || send(commands))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn set_dpi(stages: Vec<u32>, active: usize, angle_snap: bool, ripple: bool) -> Result<(), String> {
    validate_dpi(&stages, active)?;
    send_blocking(vec![vec![dpi_packet(&stages, active, angle_snap, ripple)]]).await
}

#[tauri::command]
async fn set_polling_rate(hz: u32) -> Result<(), String> {
    send_blocking(vec![vec![rate_packet(hz)?]]).await
}

#[tauri::command]
async fn set_power(sleep: u8, deep_sleep: u8, debounce: u8) -> Result<(), String> {
    send_blocking(vec![vec![power_packet(sleep, deep_sleep, debounce)?]]).await
}

#[derive(Deserialize)]
struct MacroUpload {
    slot: u8,
    mode: u8,
    repeat: u8,
    events: Vec<MacroEvent>,
}

/// Macros first, then the remap that points buttons at them (as the vendor app orders it).
#[tauri::command]
async fn set_buttons(slots: Vec<[u8; 3]>, macros: Vec<MacroUpload>) -> Result<(), String> {
    let mut commands = Vec::new();
    for m in &macros {
        commands.push(macro_reports(m.slot, m.mode, m.repeat, &m.events)?);
    }
    commands.push(vec![buttons_packet(&slots)?]);
    send_blocking(commands).await
}

#[tauri::command]
async fn factory_reset() -> Result<(), String> {
    send_blocking(vec![vec![reset_packet()]]).await
}

/// Windows' own mouse settings (pointer speed, double-click speed, …), like the vendor's "Mouse Attribute".
#[tauri::command]
fn open_mouse_settings() -> Result<(), String> {
    std::process::Command::new("control").arg("main.cpl").spawn().map(|_| ()).map_err(|e| e.to_string())
}

// ---- Tray & start with Windows (both opt-in, set from the Device tab) ----
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Manager, WindowEvent,
};

/// Closing the window hides it to the tray instead of quitting.
static TRAY_ON: AtomicBool = AtomicBool::new(false);
/// Passed by the Windows startup entry: start hidden in the tray.
const TRAY_ARG: &str = "--tray";
const RUN_KEY: &str = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run";
const RUN_VALUE: &str = "R1 Control";

fn show_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

#[tauri::command]
fn set_tray(app: AppHandle, enabled: bool) {
    TRAY_ON.store(enabled, Ordering::Relaxed);
    if let Some(t) = app.tray_by_id("main") {
        let _ = t.set_visible(enabled);
    }
    if !enabled {
        show_main(&app); // never leave the window hidden with no tray icon to bring it back
    }
}

fn reg(args: &[&str]) -> std::io::Result<std::process::ExitStatus> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    std::process::Command::new("reg").args(args).creation_flags(CREATE_NO_WINDOW).status()
}

#[tauri::command]
fn get_autostart() -> bool {
    reg(&["query", RUN_KEY, "/v", RUN_VALUE]).is_ok_and(|s| s.success())
}

#[tauri::command]
fn set_autostart(enabled: bool) -> Result<(), String> {
    let status = if enabled {
        let exe = std::env::current_exe().map_err(|e| e.to_string())?;
        let cmd = format!("\"{}\" {TRAY_ARG}", exe.display());
        reg(&["add", RUN_KEY, "/v", RUN_VALUE, "/t", "REG_SZ", "/d", &cmd, "/f"])
    } else {
        reg(&["delete", RUN_KEY, "/v", RUN_VALUE, "/f"])
    }
    .map_err(|e| e.to_string())?;
    if status.success() || !enabled { Ok(()) } else { Err("Windows refused the startup entry".into()) }
}

fn setup_tray(app: &tauri::App) -> tauri::Result<()> {
    let to_tray = std::env::args().any(|a| a == TRAY_ARG);
    TRAY_ON.store(to_tray, Ordering::Relaxed);
    let open = MenuItem::with_id(app, "open", "Open R1 Control", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
    let tray = TrayIconBuilder::with_id("main")
        .icon(app.default_window_icon().cloned().expect("bundle icon"))
        .tooltip("R1 Control")
        .menu(&Menu::with_items(app, &[&open, &quit])?)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, e| match e.id().as_ref() {
            "open" => show_main(app),
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|t, e| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = e {
                show_main(t.app_handle());
            }
        })
        .build(app)?;
    tray.set_visible(to_tray)?;
    if !to_tray {
        show_main(app.handle());
    }
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    thread::spawn(monitor);
    tauri::Builder::default()
        .setup(|app| Ok(setup_tray(app)?))
        .on_window_event(|w, e| {
            if let WindowEvent::CloseRequested { api, .. } = e {
                if TRAY_ON.load(Ordering::Relaxed) {
                    api.prevent_close();
                    let _ = w.hide();
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            device_status,
            set_dpi,
            set_polling_rate,
            set_power,
            set_buttons,
            factory_reset,
            open_mouse_settings,
            set_tray,
            get_autostart,
            set_autostart
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
