//! Attack Shark R1 HID protocol, reverse-engineered from the vendor Mouse.exe / hiddriver.dll.
//! Config goes out as HID feature reports to the collection with usage page 0x000B; byte 0 is the command.

pub const VID: u16 = 0x1D57;
pub const PID_WIRED: u16 = 0xFA61;
pub const PID_DONGLE: u16 = 0xFA60;
pub const FEATURE_USAGE_PAGE: u16 = 0x000B;
/// Collection that streams status input reports (battery, DPI stage).
pub const STATUS_USAGE_PAGE: u16 = 0x000A;

pub const DPI_MIN: u32 = 100;
pub const DPI_MAX: u32 = 18000;
pub const MAX_STAGES: usize = 8;

/// DAT_0041c4a0 in Mouse.exe: sensor code per DPI step index.
const DPI_TABLE: [u8; 220] = [
    1, 2, 3, 4, 5, 6, 8, 9, 10, 11, 12, 14, 15, 16, 17, 18, 19, 21, 22, 23, 24, 25, 27, 28, 29,
    30, 31, 32, 34, 35, 36, 37, 38, 39, 41, 42, 43, 44, 45, 47, 48, 49, 50, 51, 52, 54, 55, 56,
    57, 58, 59, 61, 62, 63, 64, 65, 67, 68, 69, 70, 71, 72, 74, 75, 76, 77, 78, 79, 81, 82, 83,
    84, 85, 87, 88, 89, 90, 91, 92, 94, 95, 96, 97, 98, 99, 101, 102, 103, 104, 105, 107, 108,
    109, 110, 111, 112, 114, 115, 116, 117, 118, 119, 121, 122, 123, 124, 125, 127, 128, 129,
    130, 131, 132, 134, 135, 136, 137, 138, 139, 141, 142, 143, 144, 145, 147, 148, 149, 150,
    151, 152, 154, 155, 156, 157, 158, 159, 161, 162, 163, 164, 165, 167, 168, 169, 170, 171,
    172, 174, 175, 176, 177, 178, 179, 181, 182, 183, 184, 185, 187, 188, 189, 190, 191, 192,
    194, 195, 196, 197, 198, 199, 201, 202, 203, 204, 205, 207, 208, 209, 210, 211, 212, 214,
    215, 216, 217, 218, 219, 221, 222, 223, 224, 225, 227, 228, 229, 230, 231, 232, 234, 235,
    118, 119, 121, 122, 123, 124, 125, 127, 128, 129, 130, 131, 132, 134, 135, 136, 137, 138,
    139, 141,
];

/// Vendor default per-stage LED colors (R, G, B).
const DEFAULT_COLORS: [[u8; 3]; 8] = [
    [255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 0],
    [0, 255, 255], [255, 0, 255], [255, 64, 0], [255, 255, 255],
];

/// (sensor code, high-range bit, flag) for one stage, mirroring FUN_00413f00.
fn encode_dpi(dpi: u32) -> (u8, u8, u8) {
    let step = (dpi / 100) as usize;
    let (idx, hi, flag) = match step {
        0..=100 => (step * 2 - 1, 0, 0),
        101..=120 => (step + 99, 0, 1),
        121..=200 => (step - 1, 1, 0),
        _ => ((step - 200) / 2 + 199, 1, 1),
    };
    (DPI_TABLE[idx], hi, flag)
}

fn put_checksum(buf: &mut [u8], start: usize, end: usize) {
    let sum: u16 = buf[start..end].iter().fold(0u16, |s, &b| s.wrapping_add(b as u16));
    buf[end..end + 2].copy_from_slice(&sum.to_be_bytes());
}

pub fn validate_dpi(stages: &[u32], active: usize) -> Result<(), String> {
    if stages.is_empty() || stages.len() > MAX_STAGES {
        return Err(format!("need 1..{MAX_STAGES} DPI stages"));
    }
    if stages.iter().any(|&d| !(DPI_MIN..=DPI_MAX).contains(&d) || d % 100 != 0) {
        return Err(format!("DPI must be {DPI_MIN}..{DPI_MAX} in steps of 100"));
    }
    if active >= stages.len() {
        return Err("active stage out of range".into());
    }
    Ok(())
}

/// `active` is 0-based. Call `validate_dpi` first. Angle snap and ripple control ride in this packet
/// (profile fields +0x944 / +0x940, set by the vendor's On/Off radio groups).
pub fn dpi_packet(stages: &[u32], active: usize, angle_snap: bool, ripple: bool) -> Vec<u8> {
    let mut buf = vec![0u8; 0x38];
    buf[..3].copy_from_slice(&[0x04, 0x38, 0x01]);
    buf[3] = angle_snap as u8;
    buf[4] = ripple as u8;
    let mut hi_mask = 0u8;
    for (i, &dpi) in stages.iter().enumerate() {
        let (code, hi, flag) = encode_dpi(dpi);
        buf[5] |= 1 << i;
        hi_mask |= hi << i;
        buf[8 + i] = code;
        buf[16 + i] = flag;
    }
    buf[6] = hi_mask;
    buf[7] = hi_mask;
    buf[24] = active as u8 + 1;
    for (i, rgb) in DEFAULT_COLORS.iter().enumerate() {
        buf[25 + i * 3..28 + i * 3].copy_from_slice(rgb);
    }
    buf[49] = 0x02;
    put_checksum(&mut buf, 3, 50);
    buf
}

pub fn rate_packet(hz: u32) -> Result<Vec<u8>, String> {
    let bits = match hz {
        125 => 0x08,
        250 => 0x04,
        500 => 0x02,
        1000 => 0x01,
        _ => return Err(format!("unsupported polling rate {hz}")),
    };
    let mut buf = vec![0u8; 9];
    buf[..5].copy_from_slice(&[0x06, 0x09, 0x01, bits, !bits]);
    Ok(buf)
}

pub const SLEEP_RANGE: std::ops::RangeInclusive<u8> = 1..=60; // half-minutes
pub const DEEP_SLEEP_RANGE: std::ops::RangeInclusive<u8> = 1..=60; // minutes
pub const DEBOUNCE_RANGE: std::ops::RangeInclusive<u8> = 2..=25; // ms

/// Power packet (FUN_00413bc0, cmd 0x05). The vendor packs the LED settings into the same report; the R1 has
/// no user lighting (its light page is hidden), so those fields carry the vendor defaults
/// (mode 0, brightness 8, breath speed 6, color 0xff0000).
pub fn power_packet(sleep: u8, deep_sleep: u8, debounce: u8) -> Result<Vec<u8>, String> {
    if !SLEEP_RANGE.contains(&sleep) || !DEEP_SLEEP_RANGE.contains(&deep_sleep) || !DEBOUNCE_RANGE.contains(&debounce) {
        return Err("sleep 1..60 (×30 s), deep sleep 1..60 min, key response 2..25 ms".into());
    }
    const MODE: u8 = 0;
    const BRIGHTNESS: u8 = 8;
    const BREATH: u8 = 6;
    let mut buf = vec![0u8; 0x0f];
    buf[..3].copy_from_slice(&[0x05, 0x0f, 0x01]);
    buf[3] = MODE << 4;
    // Deep sleep is split across two nibbles: high nibble here, low nibble in buf[5].
    buf[4] = (deep_sleep & 0xf0) | (9 - BREATH);
    buf[5] = (deep_sleep << 4) | if MODE == 1 || MODE == 9 { BRIGHTNESS } else { 8 };
    buf[6..9].copy_from_slice(&[0x00, 0x00, 0xff]);
    buf[9] = sleep;
    buf[10] = debounce;
    put_checksum(&mut buf, 3, 11);
    Ok(buf)
}

pub const BUTTON_SLOTS: usize = 18;

/// Button remap packet (FUN_004145a0, cmd 0x08): 18 slots of 3 wire bytes each.
pub fn buttons_packet(slots: &[[u8; 3]]) -> Result<Vec<u8>, String> {
    if slots.len() != BUTTON_SLOTS {
        return Err(format!("need {BUTTON_SLOTS} button slots"));
    }
    let mut buf = vec![0u8; 0x3b];
    buf[..3].copy_from_slice(&[0x08, 0x3b, 0x01]);
    for (i, s) in slots.iter().enumerate() {
        buf[3 + i * 3..6 + i * 3].copy_from_slice(s);
    }
    put_checksum(&mut buf, 3, 0x39);
    Ok(buf)
}

/// One recorded macro event: HID usage (or 0xf1..0xf5 for left/right/middle/forward/back mouse buttons),
/// press or release, and the delay in ms before the next event.
#[derive(serde::Deserialize, Clone, Copy)]
pub struct MacroEvent {
    pub key: u8,
    pub down: bool,
    pub delay: u16,
}

pub const MAX_MACRO_EVENTS: usize = 46;
const MACRO_BODY: usize = 100; // bytes 29..0x81, two per record

/// Macro packet (FUN_004142f0, cmd 0x09) for the macro bound to button `slot` (1-based).
/// mode: 0 = play `repeat` times, 1 = repeat until any key, 2 = repeat while held.
/// Returns the three 64-byte reports the vendor sends over USB.
pub fn macro_reports(slot: u8, mode: u8, repeat: u8, events: &[MacroEvent]) -> Result<Vec<Vec<u8>>, String> {
    if !(1..=BUTTON_SLOTS as u8).contains(&slot) || mode > 2 {
        return Err("bad macro slot or mode".into());
    }
    if events.is_empty() || events.len() > MAX_MACRO_EVENTS {
        return Err(format!("a macro needs 1..{MAX_MACRO_EVENTS} events"));
    }
    let mut body = Vec::with_capacity(MACRO_BODY);
    for e in events {
        let flag = if e.down { 0x01 } else { 0x81 };
        let tenths = |ms: u16| ((ms.max(1) as f32 / 10.0 + 0.5) as u8) | flag;
        if e.delay < 0x4f7 {
            body.extend_from_slice(&[tenths(e.delay), e.key]);
        } else {
            // Long delays: the remainder rides on the event, whole 200 ms units follow as a type-3 record.
            body.extend_from_slice(&[tenths(e.delay % 200), e.key, (e.delay / 200) as u8, 3]);
        }
    }
    if events.iter().filter(|e| e.delay >= 0x4f7).count() > 10 || body.len() > MACRO_BODY {
        return Err("macro too long for the mouse: fewer events or shorter long delays".into());
    }
    let mut buf = vec![0u8; 300];
    buf[..8].copy_from_slice(&[0x09, 0x83, slot, mode, 0xff, 0xff, 0xff, repeat.max(1)]);
    buf[28] = (body.len() / 2) as u8;
    buf[29..29 + body.len()].copy_from_slice(&body);
    put_checksum(&mut buf, 3, 0x81);
    // Wired transfer: header 09 40 <slot> <chunk>, then 60 payload bytes from offset 3.
    Ok((0..3)
        .map(|i| {
            let mut r = vec![0x09, 0x40, slot, i as u8];
            r.extend_from_slice(&buf[3 + i * 60..63 + i * 60]);
            r
        })
        .collect())
}

/// Factory reset (sent by the vendor's "reset profile").
pub fn reset_packet() -> Vec<u8> {
    vec![0x0c, 0x0a, 0x01, 0xfe, 0x01, 0xfe, 0, 0, 0, 0]
}

/// Status input report (id 3) from hiddriver.dll's monitor: 03 <code u16 LE> <value u16 LE>.
/// code 0x4010 = battery (value lo: awake, hi: level 1..10), 0x1010 = active DPI stage (1-based),
/// 0x5010 = the mouse confirming a config write over 2.4G (value lo 0 = ok; Mouse.exe FUN_00413200).
pub enum Status {
    Battery { level: u8, awake: bool },
    DpiStage(u8),
    Ack,
}

pub fn parse_status(r: &[u8]) -> Option<Status> {
    if r.len() < 5 || r[0] != 3 {
        return None;
    }
    match u16::from_le_bytes([r[1], r[2]]) {
        0x4010 if (1..=10).contains(&r[4]) => Some(Status::Battery { level: r[4], awake: r[3] != 0 }),
        0x1010 if (1..=8).contains(&r[3]) => Some(Status::DpiStage(r[3])),
        0x5010 if r[3] == 0 => Some(Status::Ack),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dpi_packet_matches_python_reference() {
        // Same bytes r1.py produced for this input.
        let p = dpi_packet(&[2600, 3800, 4700, 4900, 6200, 18000], 3, false, false);
        let expected = "04380100003f20203d596e7391d300000000000000000000\
                        04ff000000ff000000ffffff0000ffffff00ffff4000ffffff02109300000000";
        let hex: String = p.iter().map(|b| format!("{b:02x}")).collect();
        assert_eq!(hex, expected);
    }

    #[test]
    fn encode_edges() {
        assert_eq!(encode_dpi(100), (2, 0, 0));
        assert_eq!(encode_dpi(10000), (235, 0, 0));
        assert_eq!(encode_dpi(10100), (118, 0, 1));
        assert_eq!(encode_dpi(18000), (211, 1, 0));
    }

    #[test]
    fn rate() {
        assert_eq!(rate_packet(1000).unwrap(), [6, 9, 1, 1, 0xfe, 0, 0, 0, 0]);
        assert!(rate_packet(2000).is_err());
    }

    fn sum_ok(p: &[u8], start: usize, end: usize) -> bool {
        let s: u16 = p[start..end].iter().fold(0u16, |s, &b| s.wrapping_add(b as u16));
        p[end..end + 2] == s.to_be_bytes()
    }

    #[test]
    fn sensor_flags() {
        let p = dpi_packet(&[800], 0, true, true);
        assert_eq!(&p[3..5], &[1, 1]);
        assert!(sum_ok(&p, 3, 50));
    }

    #[test]
    fn power() {
        // Vendor defaults: sleep 1 (30 s), deep sleep 10 min, key response 4 ms.
        let p = power_packet(1, 10, 4).unwrap();
        assert_eq!(&p[..11], &[5, 0x0f, 1, 0, 0x03, 0xa8, 0, 0, 0xff, 1, 4]);
        assert!(sum_ok(&p, 3, 11));
        assert_eq!(power_packet(60, 60, 25).unwrap()[4..6], [0x33, 0xc8]);
        assert!(power_packet(0, 10, 4).is_err());
        assert!(power_packet(1, 10, 26).is_err());
    }

    #[test]
    fn buttons() {
        let p = buttons_packet(&[[2, 0, 0]; BUTTON_SLOTS]).unwrap();
        assert_eq!(p.len(), 0x3b);
        assert_eq!(&p[..6], &[8, 0x3b, 1, 2, 0, 0]);
        assert!(sum_ok(&p, 3, 0x39));
        assert!(buttons_packet(&[[2, 0, 0]; 6]).is_err());
    }

    #[test]
    fn macros() {
        let ev = |key, down, delay| MacroEvent { key, down, delay };
        let r = macro_reports(7, 0, 1, &[ev(0x04, true, 50), ev(0x04, false, 2000)]).unwrap();
        assert_eq!(r.len(), 3);
        assert!(r.iter().all(|c| c.len() == 64));
        assert_eq!(&r[0][..10], &[9, 0x40, 7, 0, 0, 0xff, 0xff, 0xff, 1, 0]);
        // body starts at buf[29] = chunk 0 byte 30: count, then [delay|flag, key] records
        assert_eq!(&r[0][29..36], &[3, 5 | 1, 0x04, 1 | 0x81, 0x04, 10, 3]);
        assert!(macro_reports(0, 0, 1, &[ev(4, true, 10)]).is_err());
        assert!(macro_reports(1, 0, 1, &[]).is_err());
    }

    #[test]
    fn status() {
        assert!(matches!(parse_status(&[3, 0x10, 0x40, 1, 7]), Some(Status::Battery { level: 7, awake: true })));
        assert!(matches!(parse_status(&[3, 0x10, 0x10, 2, 0]), Some(Status::DpiStage(2))));
        assert!(parse_status(&[2, 0x10, 0x40, 1, 7]).is_none());
        assert!(matches!(parse_status(&[3, 0x10, 0x50, 0, 0]), Some(Status::Ack)));
        assert!(parse_status(&[3, 0x10, 0x50, 1, 0]).is_none());
    }

    #[test]
    fn validation() {
        assert!(validate_dpi(&[800], 0).is_ok());
        assert!(validate_dpi(&[850], 0).is_err());
        assert!(validate_dpi(&[800], 1).is_err());
        assert!(validate_dpi(&[], 0).is_err());
    }
}
