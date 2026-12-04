//! Steam 第三方游戏（非 Steam 快捷方式）注入。
//!
//! Steam 将「添加非 Steam 游戏」的结果保存在
//! `userdata/<accountId>/config/shortcuts.vdf`（二进制 VDF）中。
//! 本模块直接读写该文件：按显示名匹配已有条目，命中则更新，否则追加一条。
//! 快捷方式目标为 EndProtocol 主程序，启动选项、图标与显示名由调用方传入。
//!
//! 另外提供 Overlay 相关的两件事：
//! - 为 `.lnk` 写入「以管理员身份运行」（RunAsAdmin）标志；
//! - 把「开始」菜单里的 Steam 快捷方式也提升为管理员运行。
//!
//! 允许 Steam 运行中写入：Steam 退出时会用内存中的列表覆盖 `shortcuts.vdf`，
//! 因此写完后提示用户「先完全退出 Steam 再重启」是调用方（UI）的责任。

use std::fs;
use std::path::{Path, PathBuf};
#[cfg(target_os = "windows")]
use std::time::{SystemTime, UNIX_EPOCH};

pub const TYPE_OBJECT: u8 = 0x00;
const TYPE_STRING: u8 = 0x01;
const TYPE_INT32: u8 = 0x02;
const TYPE_FLOAT: u8 = 0x03;
const TYPE_POINTER: u8 = 0x04;
const TYPE_WSTRING: u8 = 0x05;
const TYPE_COLOR: u8 = 0x06;
const TYPE_UINT64: u8 = 0x07;
const TYPE_END: u8 = 0x08;

#[derive(Debug, Clone)]
enum VdfValue {
    Object(Vec<(String, VdfValue)>),
    String(String),
    Int32(i32),
    Float(f32),
    Pointer(u32),
    WideString(Vec<u16>),
    Color(u32),
    UInt64(u64),
}

struct ShortcutsFile {
    root_key: String,
    entries: Vec<(String, VdfValue)>,
    trailing_end_bytes: usize,
}

/// Steam 库条目的全部可配置字段。
pub struct SteamShortcut<'a> {
    /// Steam 库中显示的条目名（同时用于去重：同名条目会被更新而不是重复追加）。
    pub name: &'a str,
    /// 启动目标 exe（写入 VDF 时加引号）。
    pub exe_path: &'a Path,
    /// 启动选项，例如 `--silent --launch-game --dx11`。
    pub launch_options: &'a str,
    /// 图标文件路径；`None` 时回退为 exe 自身路径。
    pub icon_path: Option<&'a Path>,
}

/// 将第三方游戏条目写入当前 Steam 账户的快捷方式，返回 `shortcuts.vdf` 路径。
pub fn add_shortcut(shortcut: &SteamShortcut<'_>) -> Result<PathBuf, String> {
    #[cfg(target_os = "windows")]
    {
        let steam_root = find_steam_root().ok_or_else(|| {
            "Steam installation was not found. Make sure Steam is installed.".to_string()
        })?;
        let shortcuts_path = find_shortcuts_file(&steam_root)?;

        let bytes = match fs::read(&shortcuts_path) {
            Ok(bytes) => bytes,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Vec::new(),
            Err(error) => {
                return Err(format!(
                    "Could not read {}: {error}",
                    shortcuts_path.display()
                ));
            }
        };

        let mut file = parse_shortcuts(&bytes)?;
        upsert_shortcut(&mut file, shortcut);
        write_atomically(&shortcuts_path, &encode_shortcuts(&file))?;
        Ok(shortcuts_path)
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = shortcut;
        Err("Steam shortcuts can only be added on Windows.".to_string())
    }
}

/// 定位 Steam 安装目录（注册表优先，其次 `Program Files`）。
#[cfg(target_os = "windows")]
pub fn steam_root() -> Result<PathBuf, String> {
    find_steam_root().ok_or_else(|| {
        "Steam installation was not found. Make sure Steam is installed.".to_string()
    })
}

#[cfg(not(target_os = "windows"))]
pub fn steam_root() -> Result<PathBuf, String> {
    Err("Steam is only supported on Windows.".to_string())
}

/// 在解析后的 shortcuts 列表中更新或追加一条快捷方式。
fn upsert_shortcut(file: &mut ShortcutsFile, shortcut: &SteamShortcut<'_>) {
    let exe = format!("\"{}\"", shortcut.exe_path.display());
    let start_dir = shortcut
        .exe_path
        .parent()
        .map(|dir| format!("\"{}\"", dir.display()))
        .unwrap_or_default();
    let icon = shortcut
        .icon_path
        .unwrap_or(shortcut.exe_path)
        .display()
        .to_string();
    let app_id = steam_app_id(&exe, shortcut.name) as i32;

    let existing = file.entries.iter_mut().find_map(|(_, value)| match value {
        VdfValue::Object(fields) if field_string(fields, "AppName") == Some(shortcut.name) => {
            Some(fields)
        }
        _ => None,
    });

    if let Some(fields) = existing {
        set_string(fields, "Exe", exe);
        set_string(fields, "StartDir", start_dir);
        set_string(fields, "icon", icon);
        set_string(fields, "LaunchOptions", shortcut.launch_options.to_string());
        set_i32(fields, "appid", app_id);
        return;
    }

    let fields = vec![
        ("appid".to_string(), VdfValue::Int32(app_id)),
        (
            "AppName".to_string(),
            VdfValue::String(shortcut.name.to_string()),
        ),
        ("Exe".to_string(), VdfValue::String(exe)),
        ("StartDir".to_string(), VdfValue::String(start_dir)),
        ("icon".to_string(), VdfValue::String(icon)),
        ("ShortcutPath".to_string(), VdfValue::String(String::new())),
        (
            "LaunchOptions".to_string(),
            VdfValue::String(shortcut.launch_options.to_string()),
        ),
        ("IsHidden".to_string(), VdfValue::Int32(0)),
        ("AllowDesktopConfig".to_string(), VdfValue::Int32(1)),
        ("AllowOverlay".to_string(), VdfValue::Int32(1)),
        ("OpenVR".to_string(), VdfValue::Int32(0)),
        ("LastPlayTime".to_string(), VdfValue::Int32(0)),
        ("tags".to_string(), VdfValue::Object(Vec::new())),
    ];

    let index = next_entry_index(&file.entries);
    file.entries.push((index, VdfValue::Object(fields)));
}

fn field_string<'a>(fields: &'a [(String, VdfValue)], key: &str) -> Option<&'a str> {
    fields
        .iter()
        .find(|(field_key, _)| field_key == key)
        .and_then(|(_, value)| match value {
            VdfValue::String(text) => Some(text.as_str()),
            _ => None,
        })
}

fn set_string(fields: &mut Vec<(String, VdfValue)>, key: &str, value: String) {
    match fields.iter_mut().find(|(field_key, _)| field_key == key) {
        Some((_, slot)) => *slot = VdfValue::String(value),
        None => fields.push((key.to_string(), VdfValue::String(value))),
    }
}

fn set_i32(fields: &mut Vec<(String, VdfValue)>, key: &str, value: i32) {
    match fields.iter_mut().find(|(field_key, _)| field_key == key) {
        Some((_, slot)) => *slot = VdfValue::Int32(value),
        None => fields.push((key.to_string(), VdfValue::Int32(value))),
    }
}

fn next_entry_index(entries: &[(String, VdfValue)]) -> String {
    entries
        .iter()
        .filter_map(|(key, _)| key.parse::<u64>().ok())
        .max()
        .map(|max| max.saturating_add(1).to_string())
        .unwrap_or_else(|| "0".to_string())
}

/// Steam 为非 Steam 快捷方式生成的 AppID：CRC32(Exe + AppName) | 0x80000000。
fn steam_app_id(exe: &str, name: &str) -> u32 {
    let mut crc: u32 = 0xFFFF_FFFF;
    for byte in exe.bytes().chain(name.bytes()) {
        crc ^= u32::from(byte);
        for _ in 0..8 {
            crc = if crc & 1 != 0 {
                (crc >> 1) ^ 0xEDB8_8320
            } else {
                crc >> 1
            };
        }
    }
    (!crc) | 0x8000_0000
}

fn parse_shortcuts(bytes: &[u8]) -> Result<ShortcutsFile, String> {
    if bytes.is_empty() {
        return Ok(ShortcutsFile {
            root_key: "shortcuts".to_string(),
            entries: Vec::new(),
            trailing_end_bytes: 0,
        });
    }

    let mut parser = Parser::new(bytes);
    if parser.byte()? != TYPE_OBJECT {
        return Err("shortcuts.vdf does not start with an object.".to_string());
    }
    let root_key = parser.cstring()?;
    if !root_key.eq_ignore_ascii_case("shortcuts") {
        return Err("shortcuts.vdf has an unexpected root key.".to_string());
    }
    let entries = parser.entries()?;
    let trailing = &bytes[parser.pos..];
    if trailing.iter().any(|byte| *byte != TYPE_END) {
        return Err("shortcuts.vdf contains unexpected trailing data.".to_string());
    }

    Ok(ShortcutsFile {
        root_key,
        entries,
        trailing_end_bytes: trailing.len(),
    })
}

fn encode_shortcuts(file: &ShortcutsFile) -> Vec<u8> {
    let mut out = Vec::new();
    out.push(TYPE_OBJECT);
    write_cstring(&mut out, &file.root_key);
    for (key, value) in &file.entries {
        write_value(&mut out, key, value);
    }
    out.push(TYPE_END);
    out.extend(std::iter::repeat(TYPE_END).take(file.trailing_end_bytes));
    out
}

fn write_value(out: &mut Vec<u8>, key: &str, value: &VdfValue) {
    match value {
        VdfValue::Object(entries) => {
            out.push(TYPE_OBJECT);
            write_cstring(out, key);
            for (child_key, child_value) in entries {
                write_value(out, child_key, child_value);
            }
            out.push(TYPE_END);
        }
        VdfValue::String(text) => {
            out.push(TYPE_STRING);
            write_cstring(out, key);
            write_cstring(out, text);
        }
        VdfValue::Int32(value) => {
            out.push(TYPE_INT32);
            write_cstring(out, key);
            out.extend_from_slice(&value.to_le_bytes());
        }
        VdfValue::Float(value) => {
            out.push(TYPE_FLOAT);
            write_cstring(out, key);
            out.extend_from_slice(&value.to_le_bytes());
        }
        VdfValue::Pointer(value) => {
            out.push(TYPE_POINTER);
            write_cstring(out, key);
            out.extend_from_slice(&value.to_le_bytes());
        }
        VdfValue::WideString(units) => {
            out.push(TYPE_WSTRING);
            write_cstring(out, key);
            for unit in units {
                out.extend_from_slice(&unit.to_le_bytes());
            }
            out.extend_from_slice(&[0, 0]);
        }
        VdfValue::Color(value) => {
            out.push(TYPE_COLOR);
            write_cstring(out, key);
            out.extend_from_slice(&value.to_le_bytes());
        }
        VdfValue::UInt64(value) => {
            out.push(TYPE_UINT64);
            write_cstring(out, key);
            out.extend_from_slice(&value.to_le_bytes());
        }
    }
}

fn write_cstring(out: &mut Vec<u8>, value: &str) {
    out.extend_from_slice(value.as_bytes());
    out.push(0);
}

struct Parser<'a> {
    data: &'a [u8],
    pos: usize,
}

impl<'a> Parser<'a> {
    fn new(data: &'a [u8]) -> Self {
        Self { data, pos: 0 }
    }

    fn byte(&mut self) -> Result<u8, String> {
        let byte = self
            .data
            .get(self.pos)
            .copied()
            .ok_or_else(|| "Unexpected end of shortcuts.vdf.".to_string())?;
        self.pos += 1;
        Ok(byte)
    }

    fn take(&mut self, length: usize) -> Result<&'a [u8], String> {
        let end = self
            .pos
            .checked_add(length)
            .ok_or_else(|| "Invalid shortcuts.vdf offset.".to_string())?;
        if end > self.data.len() {
            return Err("Unexpected end of shortcuts.vdf.".to_string());
        }
        let slice = &self.data[self.pos..end];
        self.pos = end;
        Ok(slice)
    }

    fn cstring(&mut self) -> Result<String, String> {
        let rest = &self.data[self.pos..];
        let length = rest
            .iter()
            .position(|byte| *byte == 0)
            .ok_or_else(|| "Unterminated string in shortcuts.vdf.".to_string())?;
        let value = String::from_utf8_lossy(&rest[..length]).into_owned();
        self.pos += length + 1;
        Ok(value)
    }

    fn entries(&mut self) -> Result<Vec<(String, VdfValue)>, String> {
        let mut entries = Vec::new();
        loop {
            let kind = self.byte()?;
            if kind == TYPE_END {
                return Ok(entries);
            }
            let key = self.cstring()?;
            let value = match kind {
                TYPE_OBJECT => VdfValue::Object(self.entries()?),
                TYPE_STRING => VdfValue::String(self.cstring()?),
                TYPE_INT32 => VdfValue::Int32(i32::from_le_bytes(self.bytes4()?)),
                TYPE_FLOAT => VdfValue::Float(f32::from_le_bytes(self.bytes4()?)),
                TYPE_POINTER => VdfValue::Pointer(u32::from_le_bytes(self.bytes4()?)),
                TYPE_WSTRING => VdfValue::WideString(self.wstring()?),
                TYPE_COLOR => VdfValue::Color(u32::from_le_bytes(self.bytes4()?)),
                TYPE_UINT64 => {
                    let bytes: [u8; 8] = self
                        .take(8)?
                        .try_into()
                        .map_err(|_| "Invalid 64-bit value in shortcuts.vdf.".to_string())?;
                    VdfValue::UInt64(u64::from_le_bytes(bytes))
                }
                other => {
                    return Err(format!(
                        "Unsupported value type 0x{other:02x} in shortcuts.vdf."
                    ));
                }
            };
            entries.push((key, value));
        }
    }

    fn bytes4(&mut self) -> Result<[u8; 4], String> {
        self.take(4)?
            .try_into()
            .map_err(|_| "Invalid 32-bit value in shortcuts.vdf.".to_string())
    }

    fn wstring(&mut self) -> Result<Vec<u16>, String> {
        let mut units = Vec::new();
        loop {
            let pair = self.take(2)?;
            let unit = u16::from_le_bytes([pair[0], pair[1]]);
            if unit == 0 {
                return Ok(units);
            }
            units.push(unit);
        }
    }
}

// ---------------------------------------------------------------------------
// 第三方条目时长修复（localconfig.vdf）
// ---------------------------------------------------------------------------
//
// 背景（本机 Steam userdata 实测）：Steam 把「非 Steam 游戏」的时长写成两处，
// **同一个 32 位 appid 用了两种写法**：
//
//   "3714695302"   { "BadgeData" "020000000804" }      ← 无符号：只有徽章数据
//   "-580271994"   { "Playtime" "10" ... }             ← 有符号 int32：真正的时长
//
// 3714695302 − 2^32 = −580271994。Steam 库界面按无符号值查，只读到 BadgeData，
// 于是显示「没有时长」；真正累计的分钟数孤零零地留在相邻的有符号键里。
// 三个历史 id（2645246539 / 3288050142 / 3714695302）全部是这种分裂形态。
//
// 修复 = 把有符号键里的时长搬到无符号键下，**两边都保留**（Steam 下次仍按
// 有符号键累加，界面按无符号键读取，两边各取所需）。这是纯本地 VDF 数据修复，
// 不碰 Steam 程序、不注入、不伪造在线数据。

/// 一条第三方条目的时长修复结果。
#[derive(Debug, Clone, serde::Serialize)]
pub struct SteamPlaytimeFix {
    /// 条目显示名。
    pub name: String,
    /// 无符号 appid（Steam 界面 / 库缓存使用的那个）。
    pub app_id: u32,
    /// 有符号 int32（VDF 里以小数字符串形式存储、Steam 实际累加的那个）。
    pub signed_app_id: i32,
    /// 修复前从有符号键读到的累计分钟数。
    pub minutes: u64,
    /// 本次是否真的写了文件。
    pub changed: bool,
}

/// 把当前账户 `localconfig.vdf` 里「时长被写进有符号键」的第三方条目，
/// 按 `name → 有符号 id` 映射同步到对应的无符号键下。
///
/// `shortcuts` 是"显示名 + 我们算出的 appid"清单（来自 `shortcuts.vdf`，见
/// [`add_shortcut`] 的 `steam_app_id`），这样不必去猜本地配置里哪个键属于谁。
///
/// 幂等：已同步过的条目返回 `changed: false`，不会重复写文件。
/// **必须完全退出 Steam 再调用**，否则 Steam 退出时会用内存数据覆盖。
#[cfg(target_os = "windows")]
pub fn repair_shortcut_playtime(
    shortcuts: &[(String, u32)],
) -> Result<Vec<SteamPlaytimeFix>, String> {
    if steam_running() {
        return Err(
            "Steam is still running. Quit Steam completely (including the tray icon) and try again."
                .to_string(),
        );
    }

    let steam_root = find_steam_root().ok_or_else(|| {
        "Steam installation was not found. Make sure Steam is installed.".to_string()
    })?;
    let localconfig = find_localconfig_file(&steam_root)?;
    let text = fs::read_to_string(&localconfig)
        .map_err(|error| format!("Could not read {}: {error}", localconfig.display()))?;

    let mut results = Vec::new();
    let mut updated = text.clone();
    for (name, app_id) in shortcuts {
        // 只有置了 bit 31 的第三方 id 才会出现有符号/无符号两套写法。
        if app_id & 0x8000_0000 == 0 {
            continue;
        }
        let signed = *app_id as i32;
        let Some(minutes) = read_playtime_minutes(&text, signed) else {
            continue;
        };
        let changed = write_playtime_minutes(&mut updated, *app_id, minutes);
        results.push(SteamPlaytimeFix {
            name: name.clone(),
            app_id: *app_id,
            signed_app_id: signed,
            minutes,
            changed,
        });
    }

    if updated != text {
        write_text_atomically(&localconfig, &updated)?;
    }

    Ok(results)
}

/// 不需要 Steam 数据也能提前判断的「这个 appid 会不会踩到分裂」检查。
///
/// 置了 bit 31 的 id 才会被拆成有符号/无符号两个键；界面上显示整数的 id
/// （真正发行的 Steam 游戏）不会。
pub fn has_split_app_id(app_id: u32) -> bool {
    app_id & 0x8000_0000 != 0
}

/// 由 exe + 显示名算出 Steam 给这条第三方条目分配的 appid。
pub fn shortcut_app_id(exe_path: &Path, name: &str) -> u32 {
    let exe = format!("\"{}\"", exe_path.display());
    steam_app_id(&exe, name)
}

#[cfg(not(target_os = "windows"))]
pub fn repair_shortcut_playtime(
    _shortcuts: &[(String, u32)],
) -> Result<Vec<SteamPlaytimeFix>, String> {
    Err("Steam playtime repair is only available on Windows.".to_string())
}

/// 在 localconfig.vdf 里找到某个 appid 对应的条目块读时长。
///
/// Steam 把非 Steam 条目的 id 写成有符号 int32（如 `-580271994`）。
fn read_playtime_minutes(text: &str, app_id: i32) -> Option<u64> {
    let (start, end) = find_app_block(text, app_id)?;
    read_playtime_minutes_in_block(&text[start..end])
}

/// 确保无符号 appid 的块里也有同样的 `Playtime`；返回是否真的改了文本。
fn write_playtime_minutes(text: &mut String, app_id: u32, minutes: u64) -> bool {
    let unsigned = app_id as i64;
    match find_app_block(text, unsigned) {
        Some((start, end)) => {
            // 块已存在：有 Playtime 就对齐，没有就补一行。
            let block = &text[start..end];
            if let Some(existing) = read_playtime_minutes_in_block(block) {
                if existing == minutes {
                    return false;
                }
                let replaced = replace_playtime_in_block(block, minutes);
                text.replace_range(start..end, &replaced);
                return true;
            }
            let inserted = insert_playtime_in_block(block, minutes);
            text.replace_range(start..end, &inserted);
            true
        }
        None => {
            // 块不存在：整块补在 `"apps"` 的末尾，保持缩进与现有条目一致。
            let Some(insert_at) = apps_block_end(text) else {
                return false;
            };
            let entry = format_app_block(unsigned.to_string().as_str(), minutes);
            text.insert_str(insert_at, &entry);
            true
        }
    }
}

/// 定位 `"<app_id>"` 块的 `{` 之后到匹配 `}` 之前的字节区间。
fn find_app_block(text: &str, app_id: impl std::fmt::Display) -> Option<(usize, usize)> {
    let needle = format!("\"{app_id}\"");
    let mut search_from = 0usize;
    while let Some(offset) = text[search_from..].find(&needle) {
        let key_end = search_from + offset + needle.len();
        let after = &text[key_end..];
        let open = after.find('{')?;
        // `"appid"` 与 `{` 之间只允许空白，否则不是键。
        if !after[..open].trim().is_empty() {
            search_from = key_end;
            continue;
        }
        let open_at = key_end + open;
        let close_at = matching_brace(text, open_at)?;
        return Some((open_at + 1, close_at));
    }
    None
}

/// 从 `open`（指向 `{`）出发找配对的 `}`，跳过 VDF 里的引号字符串。
fn matching_brace(text: &str, open: usize) -> Option<usize> {
    let bytes = text.as_bytes();
    let mut depth = 0usize;
    let mut index = open;
    let mut in_string = false;
    while index < bytes.len() {
        let byte = bytes[index];
        if in_string {
            if byte == b'"' {
                in_string = false;
            }
        } else if byte == b'"' {
            in_string = true;
        } else if byte == b'{' {
            depth += 1;
        } else if byte == b'}' {
            depth -= 1;
            if depth == 0 {
                return Some(index);
            }
        }
        index += 1;
    }
    None
}

fn read_playtime_minutes_in_block(block: &str) -> Option<u64> {
    let marker = "\"Playtime\"";
    let index = block.find(marker)?;
    let rest = &block[index + marker.len()..];
    let quote_start = rest.find('"')?;
    let rest = &rest[quote_start + 1..];
    let quote_end = rest.find('"')?;
    rest[..quote_end].trim().parse::<u64>().ok()
}

fn replace_playtime_in_block(block: &str, minutes: u64) -> String {
    let marker = "\"Playtime\"";
    let Some(index) = block.find(marker) else {
        return block.to_string();
    };
    let rest = &block[index + marker.len()..];
    let Some(quote_start) = rest.find('"') else {
        return block.to_string();
    };
    let value_start = index + marker.len() + quote_start + 1;
    let after = &block[value_start..];
    let Some(quote_end) = after.find('"') else {
        return block.to_string();
    };
    let mut out = String::with_capacity(block.len() + 8);
    out.push_str(&block[..value_start]);
    out.push_str(&minutes.to_string());
    out.push_str(&block[value_start + quote_end..]);
    out
}

fn insert_playtime_in_block(block: &str, minutes: u64) -> String {
    // 沿用块内第一条子条目的缩进；空块回退到两个制表符。
    let indent = block
        .lines()
        .find(|line| line.trim_start().starts_with('"'))
        .map(|line| &line[..line.len() - line.trim_start().len()])
        .unwrap_or("\t\t");
    let mut out = String::with_capacity(block.len() + 32);
    out.push('\n');
    out.push_str(indent);
    out.push_str(&format!("\"Playtime\"\t\t\"{minutes}\""));
    out.push_str(block);
    out
}

/// `"apps"` 块的 `}` 位置（把新条目插在它前面，缩进与现有条目一致）。
fn apps_block_end(text: &str) -> Option<usize> {
    let needle = "\"apps\"";
    let index = text.find(needle)?;
    let after = &text[index + needle.len()..];
    let open = after.find('{')?;
    matching_brace(text, index + needle.len() + open)
}

fn format_app_block(app_id: &str, minutes: u64) -> String {
    format!("\t\t\t\t\t\"{app_id}\"\n\t\t\t\t\t{{\n\t\t\t\t\t\t\"Playtime\"\t\t\"{minutes}\"\n\t\t\t\t\t}}\n")
}

fn write_text_atomically(path: &Path, text: &str) -> Result<(), String> {
    let backup = path.with_extension("vdf.bak");
    fs::copy(path, &backup)
        .map_err(|error| format!("Could not back up {}: {error}", path.display()))?;
    let temp_path = path.with_extension("vdf.tmp");
    fs::write(&temp_path, text.as_bytes())
        .map_err(|error| format!("Could not write {}: {error}", temp_path.display()))?;
    fs::rename(&temp_path, path).map_err(|error| {
        let _ = fs::remove_file(&temp_path);
        format!("Could not replace {}: {error}", path.display())
    })
}

#[cfg(all(test, target_os = "windows"))]
mod localconfig_tests {
    use super::*;

    /// 与本机实测一致的分裂形态：无符号键只有 BadgeData，时长在有符号键里。
    const SAMPLE: &str = "\"UserLocalConfigStore\"\n{\n\t\"Software\"\n\t{\n\t\t\"Valve\"\n\t\t{\n\t\t\t\"Steam\"\n\t\t\t{\n\t\t\t\t\"apps\"\n\t\t\t\t{\n\t\t\t\t\t\"730\"\n\t\t\t\t\t{\n\t\t\t\t\t\t\"Playtime\"\t\t\"44468\"\n\t\t\t\t\t}\n\t\t\t\t\t\"3714695302\"\n\t\t\t\t\t{\n\t\t\t\t\t\t\"BadgeData\"\t\t\"020000000804\"\n\t\t\t\t\t}\n\t\t\t\t\t\"-580271994\"\n\t\t\t\t\t{\n\t\t\t\t\t\t\"Playtime2wks\"\t\t\"10\"\n\t\t\t\t\t\t\"Playtime\"\t\t\"10\"\n\t\t\t\t\t}\n\t\t\t\t}\n\t\t\t}\n\t\t}\n\t}\n}\n";

    #[test]
    fn reads_playtime_from_the_signed_block_only() {
        assert_eq!(read_playtime_minutes(SAMPLE, -580271994), Some(10));
        // 无符号块里没有 Playtime —— 这正是界面读不到的原因。
        assert_eq!(
            read_playtime_minutes_in_block(
                &SAMPLE[find_app_block(SAMPLE, 3714695302u32).unwrap().0
                    ..find_app_block(SAMPLE, 3714695302u32).unwrap().1]
            ),
            None
        );
        // 普通游戏 id 不受影响。
        assert_eq!(read_playtime_minutes(SAMPLE, 730), Some(44468));
    }

    #[test]
    fn copies_playtime_into_the_unsigned_block_and_keeps_the_original() {
        let mut text = SAMPLE.to_string();
        assert!(write_playtime_minutes(&mut text, 3714695302, 10));

        // 无符号块现在能读到 10 分钟。
        let (start, end) = find_app_block(&text, 3714695302u32).expect("unsigned block");
        assert_eq!(read_playtime_minutes_in_block(&text[start..end]), Some(10));
        // 有符号块原样保留（Steam 下次仍按它累加）。
        assert_eq!(read_playtime_minutes(&text, -580271994), Some(10));
        // 其它条目没被动过。
        assert_eq!(read_playtime_minutes(&text, 730), Some(44468));
        // 结构仍然配对。
        assert!(matching_brace(&text, text.find("\"UserLocalConfigStore\"").unwrap()).is_some());
    }

    #[test]
    fn writing_twice_is_idempotent() {
        let mut text = SAMPLE.to_string();
        assert!(write_playtime_minutes(&mut text, 3714695302, 10));
        let once = text.clone();
        assert!(!write_playtime_minutes(&mut text, 3714695302, 10));
        assert_eq!(text, once);
    }

    #[test]
    fn updates_an_existing_but_stale_unsigned_playtime() {
        let stale = SAMPLE.replace(
            "\"3714695302\"\n\t\t\t\t\t{\n\t\t\t\t\t\t\"BadgeData\"\t\t\"020000000804\"",
            "\"3714695302\"\n\t\t\t\t\t{\n\t\t\t\t\t\t\"BadgeData\"\t\t\"020000000804\"\n\t\t\t\t\t\t\"Playtime\"\t\t\"3\"",
        );
        let mut text = stale.clone();
        assert!(write_playtime_minutes(&mut text, 3714695302, 10));
        let (start, end) = find_app_block(&text, 3714695302u32).expect("unsigned block");
        assert_eq!(read_playtime_minutes_in_block(&text[start..end]), Some(10));
        // 没有写出第二个 Playtime 键。
        assert_eq!(
            text.matches("\"Playtime\"").count(),
            stale.matches("\"Playtime\"").count()
        );
    }

    #[test]
    fn creates_the_unsigned_block_when_steam_never_wrote_it() {
        let without_unsigned = SAMPLE.replace(
            "\t\t\t\t\t\"3714695302\"\n\t\t\t\t\t{\n\t\t\t\t\t\t\"BadgeData\"\t\t\"020000000804\"\n\t\t\t\t\t}\n",
            "",
        );
        assert!(!without_unsigned.contains("\"3714695302\""));
        let mut text = without_unsigned;
        assert!(write_playtime_minutes(&mut text, 3714695302, 10));
        let (start, end) = find_app_block(&text, 3714695302u32).expect("created block");
        assert_eq!(read_playtime_minutes_in_block(&text[start..end]), Some(10));
    }

    #[test]
    fn only_shortcut_ids_are_split() {
        assert!(has_split_app_id(3714695302));
        assert!(has_split_app_id(3288050142));
        assert!(!has_split_app_id(730));
        assert!(!has_split_app_id(1973530));
    }

    /// 真机回归：指向一份真实的 `localconfig.vdf` 副本跑一遍完整的「读有符号 →
    /// 写无符号」流程。默认跳过，需要显式给路径：
    ///
    /// ```text
    /// set EP_LOCALCONFIG=<copy of localconfig.vdf>
    /// cargo test --lib localconfig_tests::real_file -- --ignored --nocapture
    /// ```
    #[test]
    #[ignore = "needs EP_LOCALCONFIG pointing at a localconfig.vdf copy"]
    fn real_file_round_trip() {
        let Ok(path) = std::env::var("EP_LOCALCONFIG") else {
            return;
        };
        let original = std::fs::read_to_string(&path).expect("read localconfig");
        let mut text = original.clone();

        // 找一个「有符号键有 Playtime、无符号键没有」的真实分裂条目来验证。
        let mut exercised = 0usize;
        for (line_index, line) in original.lines().enumerate() {
            let _ = line_index;
            let trimmed = line.trim();
            let Some(rest) = trimmed.strip_suffix('"') else {
                continue;
            };
            let Some(body) = rest.strip_prefix('"') else {
                continue;
            };
            let Ok(signed) = body.parse::<i32>() else {
                continue;
            };
            if signed >= 0 {
                continue;
            }
            let Some(minutes) = read_playtime_minutes(&original, signed) else {
                continue;
            };
            let unsigned = signed as u32;
            let before = find_app_block(&text, unsigned as i64)
                .and_then(|(start, end)| read_playtime_minutes_in_block(&text[start..end]));
            if before == Some(minutes) {
                continue;
            }
            assert!(
                write_playtime_minutes(&mut text, unsigned, minutes),
                "unsigned block should be written for {unsigned}"
            );
            let after = find_app_block(&text, unsigned as i64)
                .and_then(|(start, end)| read_playtime_minutes_in_block(&text[start..end]));
            assert_eq!(after, Some(minutes), "unsigned block must carry {minutes}");
            // 有符号块与其它条目保持原样。
            assert_eq!(read_playtime_minutes(&text, signed), Some(minutes));
            exercised += 1;
            println!("exercised signed={signed} unsigned={unsigned} minutes={minutes}");
        }

        assert!(exercised > 0, "expected at least one split shortcut entry");
        // 整体结构仍然配对，且 Playtime 键只增不减（只补不删）。
        assert!(matching_brace(&text, text.find("\"UserLocalConfigStore\"").unwrap()).is_some());
        assert!(text.matches("\"Playtime\"").count() >= original.matches("\"Playtime\"").count());

        // 幂等：第二次不应再改任何东西。
        let snapshot = text.clone();
        for signed in [-580271994i32, -1649720757, -1006917154] {
            if let Some(minutes) = read_playtime_minutes(&snapshot, signed) {
                assert!(!write_playtime_minutes(&mut text, signed as u32, minutes));
            }
        }
        assert_eq!(text, snapshot);
    }
}

/// `steam.exe` 是否正在运行（运行中写入会被 Steam 退出时覆盖）。
#[cfg(target_os = "windows")]
fn steam_running() -> bool {
    crate::utils::process::exists_once("steam.exe")
}

#[cfg(target_os = "windows")]
fn find_localconfig_file(steam_root: &Path) -> Result<PathBuf, String> {
    let userdata = steam_root.join("userdata");
    let mut found: Vec<(SystemTime, PathBuf)> = Vec::new();
    let entries = fs::read_dir(&userdata)
        .map_err(|error| format!("Could not read {}: {error}", userdata.display()))?;
    for entry in entries.flatten() {
        let candidate = entry.path().join("config").join("localconfig.vdf");
        if candidate.is_file() {
            found.push((modified_time(&candidate), candidate));
        }
    }
    found.sort_by(|a, b| b.0.cmp(&a.0));
    found
        .into_iter()
        .map(|(_, path)| path)
        .next()
        .ok_or_else(|| {
            "Steam localconfig.vdf was not found. Sign in to Steam at least once.".to_string()
        })
}

/// 读一个 int32 字段（兼容 Steam 把它写成 `-580271994` 这类有符号值）。
fn write_atomically(path: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|error| format!("Could not create {}: {error}", parent.display()))?;
    }

    let temp_path = path.with_extension("vdf.tmp");
    fs::write(&temp_path, bytes)
        .map_err(|error| format!("Could not write {}: {error}", temp_path.display()))?;
    fs::rename(&temp_path, path).map_err(|error| {
        let _ = fs::remove_file(&temp_path);
        format!("Could not replace {}: {error}", path.display())
    })
}

// ---------------------------------------------------------------------------
// 「以管理员身份运行」快捷方式
// ---------------------------------------------------------------------------

/// 创建一个「以管理员身份运行」的 `.lnk` 快捷方式。
///
/// 先用 `WScript.Shell` 写出目标和启动参数，再用 `Shell.Application` 的
/// `StartIn`/`IsAdmin` 能力（Windows Vista 起对 `.lnk` 提供 `RunAsAdmin` 标志）。
///
/// # 参数
/// - `shortcut_path`：`.lnk` 的保存路径（缺扩展名时自动补 `.lnk`）
/// - `target`：要启动的 exe
/// - `arguments`：命令行参数
/// - `icon`：图标路径（`None` 时不设置）
/// - `description`：快捷方式备注
///
/// 返回创建好的 `.lnk` 路径。
#[cfg(target_os = "windows")]
pub fn create_elevated_shortcut(
    shortcut_path: &Path,
    target: &Path,
    arguments: &str,
    icon: Option<&Path>,
    description: &str,
) -> Result<PathBuf, String> {
    let mut shortcut_path = shortcut_path.to_path_buf();
    if !shortcut_path
        .extension()
        .is_some_and(|extension| extension.eq_ignore_ascii_case("lnk"))
    {
        shortcut_path.set_extension("lnk");
    }

    let work_dir = target
        .parent()
        .ok_or_else(|| "Could not determine the application directory.".to_string())?;

    let icon_assignment = icon
        .map(|icon| {
            format!(
                "$shortcut.IconLocation = '{}'; ",
                powershell_literal(&format!("{},0", icon.display()))
            )
        })
        .unwrap_or_default();

    // RunAsAdmin 只能通过快捷方式的 “Verb”/属性页写入；`WScript.Shell.Save()` 之后
    // 用 Shell.Application 找到该 .lnk 的 “以管理员身份运行” 动词并执行 `DoIt()`，
    // 等价于在属性页里勾选并保存，随后的写入只影响该快捷方式自身。
    let script = format!(
        "$ErrorActionPreference = 'Stop'; \
         $shell = New-Object -ComObject WScript.Shell; \
         $shortcut = $shell.CreateShortcut('{shortcut}'); \
         $shortcut.TargetPath = '{target}'; \
         $shortcut.Arguments = '{arguments}'; \
         $shortcut.WorkingDirectory = '{work_dir}'; \
         $shortcut.Description = '{description}'; \
         {icon_assignment}\
         $shortcut.Save(); \
         $path = '{shortcut}'; \
         $item = (New-Object -ComObject Shell.Application).Namespace((Split-Path $path)).ParseName((Split-Path $path -Leaf)); \
         $verb = $item.Verbs() | Where-Object {{ $_.Name -match 'admin|管理员' }} | Select-Object -First 1; \
         if ($verb) {{ $verb.DoIt() }} else {{ throw 'RunAsAdmin verb is unavailable for this shortcut.' }}",
        shortcut = powershell_literal(&shortcut_path.to_string_lossy()),
        target = powershell_literal(&target.to_string_lossy()),
        arguments = powershell_literal(arguments),
        work_dir = powershell_literal(&work_dir.to_string_lossy()),
        description = powershell_literal(description),
    );

    run_powershell(&script)?;
    Ok(shortcut_path)
}

#[cfg(not(target_os = "windows"))]
pub fn create_elevated_shortcut(
    _shortcut_path: &Path,
    _target: &Path,
    _arguments: &str,
    _icon: Option<&Path>,
    _description: &str,
) -> Result<PathBuf, String> {
    Err("Windows shortcuts can only be created on Windows.".to_string())
}

/// 「开始」菜单里指向 Steam 的快捷方式（用户级 + 公共级）。
///
/// 只返回真实存在的 `.lnk`；`steam_url.lnk`（`steam://` 协议）不在其中，
/// 它无法承载「以管理员身份运行」标志。
#[cfg(target_os = "windows")]
pub fn find_start_menu_steam_shortcuts() -> Vec<PathBuf> {
    let mut found = Vec::new();
    let mut roots = Vec::new();
    if let Some(appdata) = std::env::var_os("APPDATA") {
        roots.push(
            PathBuf::from(appdata)
                .join("Microsoft")
                .join("Windows")
                .join("Start Menu")
                .join("Programs"),
        );
    }
    if let Some(program_data) = std::env::var_os("PROGRAMDATA") {
        roots.push(
            PathBuf::from(program_data)
                .join("Microsoft")
                .join("Windows")
                .join("Start Menu")
                .join("Programs"),
        );
    }

    for root in roots {
        collect_steam_shortcuts(&root, &mut found, 0);
    }
    found
}

#[cfg(not(target_os = "windows"))]
pub fn find_start_menu_steam_shortcuts() -> Vec<PathBuf> {
    Vec::new()
}

#[cfg(target_os = "windows")]
fn collect_steam_shortcuts(dir: &Path, found: &mut Vec<PathBuf>, depth: usize) {
    // 「开始」菜单通常只有两三层嵌套，限制深度避免跟随异常目录结构。
    const MAX_DEPTH: usize = 4;

    if depth > MAX_DEPTH {
        return;
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            collect_steam_shortcuts(&path, found, depth + 1);
            continue;
        }
        if !path
            .extension()
            .is_some_and(|extension| extension.eq_ignore_ascii_case("lnk"))
        {
            continue;
        }
        let name = path
            .file_stem()
            .map(|stem| stem.to_string_lossy().to_ascii_lowercase())
            .unwrap_or_default();
        if name != "steam" {
            continue;
        }
        found.push(path);
    }
}

/// 把已有快捷方式标记为「以管理员身份运行」，返回处理过的路径列表。
///
/// 已经是管理员运行的快捷方式会被跳过（幂等）。
#[cfg(target_os = "windows")]
pub fn elevate_shortcuts(paths: &[PathBuf]) -> Vec<PathBuf> {
    let mut updated = Vec::new();
    for path in paths {
        match mark_shortcut_as_admin(path) {
            Ok(true) => updated.push(path.clone()),
            Ok(false) => {}
            Err(error) => {
                tracing::warn!(
                    "[steam] could not mark {} as administrator: {error}",
                    path.display()
                );
            }
        }
    }
    updated
}

#[cfg(not(target_os = "windows"))]
pub fn elevate_shortcuts(_paths: &[PathBuf]) -> Vec<PathBuf> {
    Vec::new()
}

/// 通过快捷方式的 “以管理员身份运行” 动词设置 RunAsAdmin；已经设置时返回 `Ok(false)`。
#[cfg(target_os = "windows")]
fn mark_shortcut_as_admin(path: &Path) -> Result<bool, String> {
    // `Verbs()` 里出现该动词即表示当前未勾选；勾选后动词消失，因此查不到时视为已完成。
    let script = format!(
        "$ErrorActionPreference = 'Stop'; \
         $path = '{}'; \
         $item = (New-Object -ComObject Shell.Application).Namespace((Split-Path $path)).ParseName((Split-Path $path -Leaf)); \
         $verb = $item.Verbs() | Where-Object {{ $_.Name -match 'admin|管理员' }} | Select-Object -First 1; \
         if (-not $verb) {{ Write-Output 'unchanged'; exit 0 }} \
         $verb.DoIt(); \
         Write-Output 'updated'",
        powershell_literal(&path.to_string_lossy())
    );

    let output = run_powershell(&script)?;
    Ok(output.trim().eq_ignore_ascii_case("updated"))
}

#[cfg(target_os = "windows")]
fn run_powershell(script: &str) -> Result<String, String> {
    use base64::Engine;
    use std::os::windows::process::CommandExt;

    let encoded_script = {
        let bytes = script
            .encode_utf16()
            .flat_map(u16::to_le_bytes)
            .collect::<Vec<_>>();
        base64::engine::general_purpose::STANDARD.encode(bytes)
    };

    let output = std::process::Command::new("powershell.exe")
        .args([
            "-NoProfile",
            "-STA",
            "-NonInteractive",
            "-ExecutionPolicy",
            "Bypass",
            "-EncodedCommand",
            &encoded_script,
        ])
        .creation_flags(windows_sys::Win32::System::Threading::CREATE_NO_WINDOW)
        .output()
        .map_err(|error| format!("Could not start PowerShell: {error}"))?;

    if !output.status.success() {
        let detail = format!(
            "{}{}",
            String::from_utf8_lossy(&output.stderr),
            String::from_utf8_lossy(&output.stdout)
        );
        let detail = detail.trim();
        return Err(if detail.is_empty() {
            format!("PowerShell exited with status {}.", output.status)
        } else {
            detail.to_string()
        });
    }

    Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}

#[cfg(target_os = "windows")]
fn powershell_literal(value: &str) -> String {
    value.replace('\'', "''")
}

// ---------------------------------------------------------------------------
// Steam 安装发现
// ---------------------------------------------------------------------------

#[cfg(target_os = "windows")]
fn find_steam_root() -> Option<PathBuf> {
    use windows_sys::Win32::System::Registry::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE};

    let registry_candidates = [
        read_registry_string(HKEY_CURRENT_USER, r"Software\Valve\Steam", "SteamPath"),
        read_registry_string(
            HKEY_LOCAL_MACHINE,
            r"SOFTWARE\WOW6432Node\Valve\Steam",
            "InstallPath",
        ),
        read_registry_string(HKEY_LOCAL_MACHINE, r"SOFTWARE\Valve\Steam", "InstallPath"),
    ];

    for candidate in registry_candidates.into_iter().flatten() {
        let path = PathBuf::from(candidate.trim().trim_matches('"'));
        if path.join("userdata").is_dir() {
            return Some(path);
        }
    }

    for variable in ["ProgramFiles(x86)", "ProgramFiles"] {
        if let Some(base) = std::env::var_os(variable) {
            let path = PathBuf::from(base).join("Steam");
            if path.join("userdata").is_dir() {
                return Some(path);
            }
        }
    }

    None
}

#[cfg(target_os = "windows")]
fn read_registry_string(
    root: windows_sys::Win32::System::Registry::HKEY,
    path: &str,
    name: &str,
) -> Option<String> {
    use windows_sys::Win32::Foundation::ERROR_SUCCESS;
    use windows_sys::Win32::System::Registry::{
        RegCloseKey, RegOpenKeyExW, RegQueryValueExW, KEY_QUERY_VALUE, REG_EXPAND_SZ, REG_SZ,
    };

    let path = wide(path);
    let mut key = std::ptr::null_mut();
    let status = unsafe { RegOpenKeyExW(root, path.as_ptr(), 0, KEY_QUERY_VALUE, &mut key) };
    if status != ERROR_SUCCESS {
        return None;
    }

    let name = wide(name);
    let mut kind = 0u32;
    let mut bytes = 0u32;
    let status = unsafe {
        RegQueryValueExW(
            key,
            name.as_ptr(),
            std::ptr::null(),
            &mut kind,
            std::ptr::null_mut(),
            &mut bytes,
        )
    };
    if status != ERROR_SUCCESS
        || (kind != REG_SZ && kind != REG_EXPAND_SZ)
        || bytes == 0
        || bytes > 65536
    {
        unsafe { RegCloseKey(key) };
        return None;
    }

    let mut buffer = vec![0u16; bytes as usize / 2 + 1];
    let status = unsafe {
        RegQueryValueExW(
            key,
            name.as_ptr(),
            std::ptr::null(),
            std::ptr::null_mut(),
            buffer.as_mut_ptr() as *mut u8,
            &mut bytes,
        )
    };
    unsafe { RegCloseKey(key) };
    if status != ERROR_SUCCESS {
        return None;
    }

    let length = buffer
        .iter()
        .position(|unit| *unit == 0)
        .unwrap_or(buffer.len());
    Some(String::from_utf16_lossy(&buffer[..length]))
}

#[cfg(target_os = "windows")]
fn wide(value: &str) -> Vec<u16> {
    use std::os::windows::ffi::OsStrExt;

    std::ffi::OsStr::new(value)
        .encode_wide()
        .chain(std::iter::once(0))
        .collect()
}

#[cfg(target_os = "windows")]
fn find_shortcuts_file(steam_root: &Path) -> Result<PathBuf, String> {
    let userdata = steam_root.join("userdata");
    if !userdata.is_dir() {
        return Err("Steam user data was not found. Sign in to Steam at least once.".to_string());
    }

    let mut existing_files: Vec<(SystemTime, PathBuf)> = Vec::new();
    let mut config_dirs: Vec<(SystemTime, PathBuf)> = Vec::new();

    let entries = fs::read_dir(&userdata)
        .map_err(|error| format!("Could not read {}: {error}", userdata.display()))?;
    for entry in entries {
        let entry = entry.map_err(|error| format!("Could not read Steam user data: {error}"))?;
        let account_dir = entry.path();
        if !account_dir.is_dir() {
            continue;
        }
        let is_account_id = account_dir
            .file_name()
            .and_then(|name| name.to_str())
            .map(|name| !name.is_empty() && name.chars().all(|ch| ch.is_ascii_digit()))
            .unwrap_or(false);
        if !is_account_id {
            continue;
        }

        let config_dir = account_dir.join("config");
        if !config_dir.is_dir() {
            continue;
        }

        let shortcuts = config_dir.join("shortcuts.vdf");
        if shortcuts.is_file() {
            existing_files.push((modified_time(&shortcuts), shortcuts));
        }
        config_dirs.push((modified_time(&config_dir), config_dir));
    }

    if let Some((_, path)) = existing_files.into_iter().max_by_key(|(time, _)| *time) {
        return Ok(path);
    }
    if let Some((_, config_dir)) = config_dirs.into_iter().max_by_key(|(time, _)| *time) {
        return Ok(config_dir.join("shortcuts.vdf"));
    }

    Err("No Steam account data was found. Sign in to Steam at least once.".to_string())
}

#[cfg(target_os = "windows")]
fn modified_time(path: &Path) -> SystemTime {
    fs::metadata(path)
        .and_then(|metadata| metadata.modified())
        .unwrap_or(UNIX_EPOCH)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_file() -> ShortcutsFile {
        ShortcutsFile {
            root_key: "shortcuts".to_string(),
            entries: vec![(
                "0".to_string(),
                VdfValue::Object(vec![
                    ("appid".to_string(), VdfValue::Int32(-42)),
                    ("AppName".to_string(), VdfValue::String("Other".to_string())),
                    (
                        "Exe".to_string(),
                        VdfValue::String("\"C:\\Games\\other.exe\"".to_string()),
                    ),
                    ("tags".to_string(), VdfValue::Object(Vec::new())),
                ]),
            )],
            trailing_end_bytes: 2,
        }
    }

    #[test]
    fn round_trips_binary_vdf() {
        let file = sample_file();
        let encoded = encode_shortcuts(&file);
        let parsed = parse_shortcuts(&encoded).expect("parse");
        assert_eq!(parsed.root_key, "shortcuts");
        assert_eq!(parsed.entries.len(), 1);
        assert_eq!(parsed.trailing_end_bytes, 2);
        assert_eq!(
            field_string(
                match &parsed.entries[0].1 {
                    VdfValue::Object(fields) => fields,
                    _ => panic!("expected object"),
                },
                "AppName"
            ),
            Some("Other")
        );
    }

    #[test]
    fn appends_new_shortcut_with_custom_name_and_icon() {
        let mut file = sample_file();
        upsert_shortcut(
            &mut file,
            &SteamShortcut {
                name: "明日方舟：终末地",
                exe_path: Path::new(r"C:\Apps\EndProtocol.exe"),
                launch_options: "--silent --launch-game --dx11",
                icon_path: Some(Path::new(r"C:\Icons\endfield.ico")),
            },
        );
        assert_eq!(file.entries.len(), 2);
        let encoded = encode_shortcuts(&file);
        let parsed = parse_shortcuts(&encoded).expect("parse");
        let fields = match &parsed.entries[1].1 {
            VdfValue::Object(fields) => fields,
            _ => panic!("expected object"),
        };
        assert_eq!(field_string(fields, "AppName"), Some("明日方舟：终末地"));
        assert_eq!(
            field_string(fields, "Exe"),
            Some("\"C:\\Apps\\EndProtocol.exe\"")
        );
        assert_eq!(
            field_string(fields, "icon"),
            Some("C:\\Icons\\endfield.ico")
        );
        assert_eq!(
            field_string(fields, "LaunchOptions"),
            Some("--silent --launch-game --dx11")
        );
        assert_eq!(parsed.entries[1].0, "1");
        let app_id = match fields.iter().find(|(key, _)| key == "appid") {
            Some((_, VdfValue::Int32(value))) => *value,
            _ => panic!("missing appid"),
        };
        assert_eq!(
            app_id,
            steam_app_id("\"C:\\Apps\\EndProtocol.exe\"", "明日方舟：终末地") as i32
        );
    }

    #[test]
    fn updates_existing_shortcut_by_name() {
        let mut file = sample_file();
        file.entries.push((
            "1".to_string(),
            VdfValue::Object(vec![(
                "AppName".to_string(),
                VdfValue::String("明日方舟：终末地".to_string()),
            )]),
        ));
        upsert_shortcut(
            &mut file,
            &SteamShortcut {
                name: "明日方舟：终末地",
                exe_path: Path::new(r"C:\Apps\EndProtocol.exe"),
                launch_options: "--silent --launch-game",
                icon_path: None,
            },
        );
        assert_eq!(file.entries.len(), 2);
        let fields = match &file.entries[1].1 {
            VdfValue::Object(fields) => fields,
            _ => panic!("expected object"),
        };
        assert_eq!(
            field_string(fields, "LaunchOptions"),
            Some("--silent --launch-game")
        );
        // 未提供图标时回退为 exe 自身路径。
        assert_eq!(
            field_string(fields, "icon"),
            Some("C:\\Apps\\EndProtocol.exe")
        );
    }
}
