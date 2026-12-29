//! 云端抽卡记录同步辅助：本地文件读取/写入、远端数据集转换、双向对比与冲突检测。
//!
//! 与云端 `src/gacha.ts` 保持同一套语义：
//! - 每个角色（`game:roleId`）一份数据集；
//! - 记录按 `seqId` 判定身份，抽卡记录只增不减；
//! - 同 `seqId` 但字段不同视为冲突（正常不会发生），由调用方按「较新一方覆盖较旧一方」处理并上报。

use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::models::gacha::{
    GachaPoolInfo, GachaRecord, GachaWeaponRecord, SavedGachaData, SavedWeaponGachaData,
};
use crate::utils::{paths, AppError};

const GAME_ENDFIELD: &str = "endfield";
const GAME_ARKNIGHTS: &str = "arknights";

/// 配置中的本地角色（`account_token_*` 下的 `roles[]`）。
#[derive(Debug, Clone)]
pub struct LocalRole {
    pub role_key: String,
    pub role_id: String,
    pub game: String,
    pub nickname: String,
    pub user_id: String,
    pub server_id: String,
    pub binding_uid: String,
    pub authorized: bool,
}

impl LocalRole {
    pub fn is_arknights(&self) -> bool {
        self.game == GAME_ARKNIGHTS
    }
}

/// 本地抽卡数据（角色寻访 + 终末地武器寻访）。
#[derive(Debug, Clone, Default)]
pub struct LocalGachaData {
    pub last_sync_time: Option<i64>,
    pub pools: BTreeMap<String, GachaPoolInfo>,
    pub records: Vec<GachaRecord>,
    pub weapon_pools: BTreeMap<String, GachaPoolInfo>,
    pub weapon_records: Vec<GachaWeaponRecord>,
}

impl LocalGachaData {
    pub fn is_empty(&self) -> bool {
        self.records.is_empty() && self.weapon_records.is_empty()
    }

    pub fn total_records(&self) -> usize {
        self.records.len() + self.weapon_records.len()
    }
}

/// 云端 `/api/v1/gacha/roles/{roleKey}` 返回的 `dataset`。
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteGachaDataset {
    #[serde(default)]
    pub last_sync_time: Option<i64>,
    #[serde(default)]
    pub pools: BTreeMap<String, GachaPoolInfo>,
    #[serde(default)]
    pub records: Vec<GachaRecord>,
    #[serde(default)]
    pub weapon_pools: BTreeMap<String, GachaPoolInfo>,
    #[serde(default)]
    pub weapon_records: Vec<GachaWeaponRecord>,
}

impl RemoteGachaDataset {
    pub fn to_local(&self, game: &str) -> LocalGachaData {
        if game == GAME_ARKNIGHTS {
            LocalGachaData {
                last_sync_time: self.last_sync_time,
                pools: self.pools.clone(),
                records: self.records.clone(),
                weapon_pools: BTreeMap::new(),
                weapon_records: Vec::new(),
            }
        } else {
            LocalGachaData {
                last_sync_time: self.last_sync_time,
                pools: self.pools.clone(),
                records: self.records.clone(),
                weapon_pools: self.weapon_pools.clone(),
                weapon_records: self.weapon_records.clone(),
            }
        }
    }
}

/// 一次同步中检测到的单条冲突（同 seqId 但内容不同）。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncConflict {
    pub kind: &'static str,
    pub seq_id: String,
    pub fields: Vec<String>,
}

/// 本地与云端的对比结果。
#[derive(Debug, Clone)]
pub struct CompareOutcome {
    /// 双方记录的并集（冲突时以本地值为准，仅供合并场景使用）。
    pub merged: LocalGachaData,
    pub local_only_records: usize,
    pub local_only_weapon_records: usize,
    pub remote_only_records: usize,
    pub remote_only_weapon_records: usize,
    pub conflicts: Vec<SyncConflict>,
    /// 合并后的卡池表与云端不同（需要回写同步）。
    pub metadata_merged: bool,
}

fn normalize_game(raw: &str) -> String {
    let lower = raw.trim().to_ascii_lowercase();
    if lower == GAME_ARKNIGHTS {
        GAME_ARKNIGHTS.to_string()
    } else {
        GAME_ENDFIELD.to_string()
    }
}

fn json_string(value: Option<&Value>) -> String {
    value
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or_default()
        .to_string()
}

/// 从 `ConfigService::get_all()` 提取所有本地角色（与 `collect_local_accounts` 一致的字段解析）。
pub fn collect_local_roles(all: &HashMap<String, Value>) -> Vec<LocalRole> {
    let mut keys: Vec<&String> = all
        .keys()
        .filter(|key| key.starts_with("account_token_"))
        .collect();
    keys.sort();

    let mut seen = HashSet::new();
    let mut roles = Vec::new();
    for key in keys {
        let user_id = key.trim_start_matches("account_token_").trim();
        if user_id.is_empty() {
            continue;
        }
        let Some(account) = all.get(key).and_then(Value::as_object) else {
            continue;
        };
        let Some(role_array) = account.get("roles").and_then(Value::as_array) else {
            continue;
        };
        for role in role_array {
            let Some(role_obj) = role.as_object() else {
                continue;
            };
            let role_id = json_string(role_obj.get("roleId"));
            if role_id.is_empty() {
                continue;
            }
            let game_raw = {
                let app = json_string(role_obj.get("app"));
                if app.is_empty() {
                    json_string(role_obj.get("game"))
                } else {
                    app
                }
            };
            let game = normalize_game(&game_raw);
            let role_key = format!("{}:{}", game, role_id);
            if !seen.insert(role_key.clone()) {
                continue;
            }
            let server_id = json_string(role_obj.get("serverId"));
            let binding_uid = json_string(role_obj.get("bindingUid"));
            let nickname = json_string(role_obj.get("nickname"));
            let authorized = role_obj
                .get("u8Authorized")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            roles.push(LocalRole {
                role_key,
                role_id,
                game,
                nickname,
                user_id: user_id.to_string(),
                server_id,
                binding_uid,
                authorized,
            });
        }
    }
    roles
}

fn to_error(error: impl std::fmt::Display) -> AppError {
    AppError::ConfigError {
        message: error.to_string(),
    }
}

fn paths_error(error: &'static str) -> AppError {
    AppError::ConfigError {
        message: error.to_string(),
    }
}

fn data_dir_file(path_result: Result<PathBuf, &'static str>) -> Result<PathBuf, AppError> {
    path_result.map_err(paths_error)
}

fn read_json_file<T: for<'de> Deserialize<'de>>(path: &PathBuf) -> Result<Option<T>, AppError> {
    if !path.exists() {
        return Ok(None);
    }
    let content = fs::read_to_string(path).map_err(to_error)?;
    let parsed = serde_json::from_str(&content).map_err(to_error)?;
    Ok(Some(parsed))
}

fn write_json_file<T: Serialize>(path: &PathBuf, value: &T) -> Result<(), AppError> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(to_error)?;
    }
    let content = serde_json::to_string_pretty(value).map_err(to_error)?;
    fs::write(path, content).map_err(to_error)?;
    Ok(())
}

fn pools_to_btree(pools: &HashMap<String, GachaPoolInfo>) -> BTreeMap<String, GachaPoolInfo> {
    pools
        .iter()
        .map(|(key, value)| (key.clone(), value.clone()))
        .collect()
}

fn btree_to_pools(pools: &BTreeMap<String, GachaPoolInfo>) -> HashMap<String, GachaPoolInfo> {
    pools
        .iter()
        .map(|(key, value)| (key.clone(), value.clone()))
        .collect()
}

fn char_records_path(role: &LocalRole) -> Result<PathBuf, AppError> {
    if role.is_arknights() {
        data_dir_file(paths::arknights_gacha_records_file_path(&role.binding_uid))
    } else {
        data_dir_file(paths::gacha_records_file_path(&role.user_id, &role.server_id))
    }
}

fn weapon_records_path(role: &LocalRole) -> Result<PathBuf, AppError> {
    data_dir_file(paths::gacha_weapon_records_file_path(
        &role.user_id,
        &role.server_id,
    ))
}

/// 读取本地抽卡记录；文件不存在时返回空结构。终末地兼容旧位置文件。
pub fn load_local(role: &LocalRole) -> Result<LocalGachaData, AppError> {
    if role.is_arknights() {
        let path = char_records_path(role)?;
        let saved: Option<SavedGachaData> = read_json_file(&path)?;
        return Ok(match saved {
            Some(data) => LocalGachaData {
                last_sync_time: data.last_sync_time,
                pools: pools_to_btree(&data.pools),
                records: data.records,
                weapon_pools: BTreeMap::new(),
                weapon_records: Vec::new(),
            },
            None => LocalGachaData::default(),
        });
    }

    let path = char_records_path(role)?;
    let mut saved_char: Option<SavedGachaData> = read_json_file(&path)?;
    if saved_char.is_none() {
        // 兼容旧位置（与 app_config.json 同级）的存量终末地记录
        if let Ok(legacy) =
            data_dir_file(paths::gacha_records_file_path_legacy(&role.user_id, &role.server_id))
        {
            saved_char = read_json_file(&legacy)?;
        }
    }
    let weapon_path = weapon_records_path(role)?;
    let saved_weapon: Option<SavedWeaponGachaData> = read_json_file(&weapon_path)?;

    let char_last = saved_char.as_ref().and_then(|data| data.last_sync_time);
    let weapon_last = saved_weapon.as_ref().and_then(|data| data.last_sync_time);
    let last_sync_time = match (char_last, weapon_last) {
        (Some(a), Some(b)) => Some(a.max(b)),
        (Some(a), None) => Some(a),
        (None, Some(b)) => Some(b),
        (None, None) => None,
    };

    Ok(LocalGachaData {
        last_sync_time,
        pools: saved_char
            .as_ref()
            .map(|data| pools_to_btree(&data.pools))
            .unwrap_or_default(),
        records: saved_char.map(|data| data.records).unwrap_or_default(),
        weapon_pools: saved_weapon
            .as_ref()
            .map(|data| pools_to_btree(&data.pools))
            .unwrap_or_default(),
        weapon_records: saved_weapon
            .map(|data| data.records)
            .unwrap_or_default(),
    })
}

/// 用给定数据集覆盖本地抽卡文件（终末地同时写入角色寻访与武器寻访两份文件）。
pub fn save_local(role: &LocalRole, data: &LocalGachaData) -> Result<(), AppError> {
    if role.is_arknights() {
        let path = char_records_path(role)?;
        let saved = SavedGachaData {
            user_id: role.binding_uid.clone(),
            server_id: "1".to_string(),
            last_sync_time: data.last_sync_time,
            pools: btree_to_pools(&data.pools),
            records: data.records.clone(),
        };
        return write_json_file(&path, &saved);
    }

    let char_path = char_records_path(role)?;
    let saved_char = SavedGachaData {
        user_id: role.user_id.clone(),
        server_id: role.server_id.clone(),
        last_sync_time: data.last_sync_time,
        pools: btree_to_pools(&data.pools),
        records: data.records.clone(),
    };
    write_json_file(&char_path, &saved_char)?;

    let weapon_path = weapon_records_path(role)?;
    let saved_weapon = SavedWeaponGachaData {
        user_id: role.user_id.clone(),
        server_id: role.server_id.clone(),
        last_sync_time: data.last_sync_time,
        pools: btree_to_pools(&data.weapon_pools),
        records: data.weapon_records.clone(),
    };
    write_json_file(&weapon_path, &saved_weapon)?;
    Ok(())
}

/// 构造上传到云端的请求体。
pub fn upload_payload(data: &LocalGachaData, source: &str, replace_existing: bool) -> Value {
    let mut body = json!({
        "source": source,
        "lastSyncTime": data.last_sync_time,
        "pools": data.pools,
        "records": data.records,
        "weaponPools": data.weapon_pools,
        "weaponRecords": data.weapon_records,
    });
    if replace_existing {
        body["replaceExisting"] = json!(true);
    }
    body
}

fn parse_seq_number(seq: &str) -> Option<i64> {
    seq.parse::<i64>().ok()
}

fn sort_char_records(game: &str, records: &mut [GachaRecord]) {
    if game == GAME_ARKNIGHTS {
        records.sort_by(|a, b| {
            let a_key = (a.gacha_ts_ms().unwrap_or(0), a.pos.unwrap_or(0));
            let b_key = (b.gacha_ts_ms().unwrap_or(0), b.pos.unwrap_or(0));
            b_key.cmp(&a_key)
        });
    } else {
        records.sort_by(|a, b| {
            let a_key = (
                parse_seq_number(&a.seq_id).unwrap_or(0),
                a.gacha_ts_ms().unwrap_or(0),
            );
            let b_key = (
                parse_seq_number(&b.seq_id).unwrap_or(0),
                b.gacha_ts_ms().unwrap_or(0),
            );
            b_key.cmp(&a_key)
        });
    }
}

fn sort_weapon_records(records: &mut [GachaWeaponRecord]) {
    records.sort_by(|a, b| {
        let a_key = (
            parse_seq_number(&a.seq_id).unwrap_or(0),
            a.gacha_ts_ms().unwrap_or(0),
        );
        let b_key = (
            parse_seq_number(&b.seq_id).unwrap_or(0),
            b.gacha_ts_ms().unwrap_or(0),
        );
        b_key.cmp(&a_key)
    });
}

/// 归一化字段值，与云端 `src/gacha.ts` 的 `canonicalize` 语义对齐：
/// `null`、缺失字段与空字符串视为同一“空值”，字符串按去除首尾空白后的值比较，
/// 对象按键排序（数组保持顺序）。
fn normalized_value(value: Option<&Value>) -> Value {
    match value {
        None | Some(Value::Null) => Value::Null,
        Some(Value::String(text)) => {
            let trimmed = text.trim();
            if trimmed.is_empty() {
                Value::Null
            } else {
                Value::String(trimmed.to_string())
            }
        }
        Some(Value::Array(items)) => {
            Value::Array(items.iter().map(|item| normalized_value(Some(item))).collect())
        }
        Some(Value::Object(map)) => {
            let mut keys: Vec<&String> = map.keys().collect();
            keys.sort();
            let mut out = serde_json::Map::new();
            for key in keys {
                let normalized = normalized_value(map.get(key));
                if !normalized.is_null() {
                    out.insert(key.clone(), normalized);
                }
            }
            Value::Object(out)
        }
        Some(other) => other.clone(),
    }
}

fn normalized_record<T: Serialize>(record: &T) -> Value {
    let value = serde_json::to_value(record).unwrap_or(Value::Null);
    normalized_value(Some(&value))
}

fn records_equal<T: Serialize>(left: &T, right: &T) -> bool {
    normalized_record(left) == normalized_record(right)
}

fn differing_fields<T: Serialize>(local: &T, remote: &T) -> Vec<String> {
    let local_value = normalized_record(local);
    let remote_value = normalized_record(remote);
    let empty = serde_json::Map::new();
    let local_obj = local_value.as_object().unwrap_or(&empty);
    let remote_obj = remote_value.as_object().unwrap_or(&empty);
    let mut keys: Vec<&String> = local_obj.keys().chain(remote_obj.keys()).collect();
    keys.sort();
    keys.dedup();
    keys.into_iter()
        .filter(|key| local_obj.get(*key) != remote_obj.get(*key))
        .map(|key| key.clone())
        .collect()
}

fn merge_pools(
    remote: &BTreeMap<String, GachaPoolInfo>,
    local: &BTreeMap<String, GachaPoolInfo>,
) -> BTreeMap<String, GachaPoolInfo> {
    let mut merged = remote.clone();
    for (key, value) in local {
        merged.insert(key.clone(), value.clone());
    }
    merged
}

fn merge_char_records(
    remote: &[GachaRecord],
    local: &[GachaRecord],
    game: &str,
) -> (Vec<GachaRecord>, usize, usize, Vec<SyncConflict>) {
    let mut by_seq: BTreeMap<String, GachaRecord> = BTreeMap::new();
    for rec in remote {
        by_seq.insert(rec.seq_id.clone(), rec.clone());
    }
    let mut local_only = 0usize;
    let mut remote_only = 0usize;
    let mut conflicts = Vec::new();
    let mut local_seen = HashSet::new();
    for rec in local {
        local_seen.insert(rec.seq_id.clone());
        match by_seq.get(&rec.seq_id) {
            None => {
                local_only += 1;
                by_seq.insert(rec.seq_id.clone(), rec.clone());
            }
            Some(remote_rec) => {
                // 冲突时合并视图保留本地值；是否采用由调用方决定。
                if !records_equal(remote_rec, rec) {
                    conflicts.push(SyncConflict {
                        kind: "char",
                        seq_id: rec.seq_id.clone(),
                        fields: differing_fields(rec, remote_rec),
                    });
                    by_seq.insert(rec.seq_id.clone(), rec.clone());
                }
            }
        }
    }
    for rec in remote {
        if !local_seen.contains(&rec.seq_id) {
            remote_only += 1;
        }
    }
    let mut records: Vec<GachaRecord> = by_seq.into_values().collect();
    sort_char_records(game, &mut records);
    (records, local_only, remote_only, conflicts)
}

fn merge_weapon_records(
    remote: &[GachaWeaponRecord],
    local: &[GachaWeaponRecord],
) -> (Vec<GachaWeaponRecord>, usize, usize, Vec<SyncConflict>) {
    let mut by_seq: BTreeMap<String, GachaWeaponRecord> = BTreeMap::new();
    for rec in remote {
        by_seq.insert(rec.seq_id.clone(), rec.clone());
    }
    let mut local_only = 0usize;
    let mut remote_only = 0usize;
    let mut conflicts = Vec::new();
    let mut local_seen = HashSet::new();
    for rec in local {
        local_seen.insert(rec.seq_id.clone());
        match by_seq.get(&rec.seq_id) {
            None => {
                local_only += 1;
                by_seq.insert(rec.seq_id.clone(), rec.clone());
            }
            Some(remote_rec) => {
                if !records_equal(remote_rec, rec) {
                    conflicts.push(SyncConflict {
                        kind: "weapon",
                        seq_id: rec.seq_id.clone(),
                        fields: differing_fields(rec, remote_rec),
                    });
                    by_seq.insert(rec.seq_id.clone(), rec.clone());
                }
            }
        }
    }
    for rec in remote {
        if !local_seen.contains(&rec.seq_id) {
            remote_only += 1;
        }
    }
    let mut records: Vec<GachaWeaponRecord> = by_seq.into_values().collect();
    sort_weapon_records(&mut records);
    (records, local_only, remote_only, conflicts)
}

/// 对比本地与远端数据集：统计双方独有记录、同 seqId 内容冲突与合并视图。
pub fn compare_and_merge(
    game: &str,
    local: &LocalGachaData,
    remote: &RemoteGachaDataset,
) -> CompareOutcome {
    let (records, local_only, remote_only, mut conflicts) =
        merge_char_records(&remote.records, &local.records, game);
    let (weapon_records, local_only_weapon, remote_only_weapon, weapon_conflicts) =
        if game == GAME_ARKNIGHTS {
            (Vec::new(), 0, 0, Vec::new())
        } else {
            merge_weapon_records(&remote.weapon_records, &local.weapon_records)
        };
    conflicts.extend(weapon_conflicts);

    let pools = merge_pools(&remote.pools, &local.pools);
    let weapon_pools = if game == GAME_ARKNIGHTS {
        BTreeMap::new()
    } else {
        merge_pools(&remote.weapon_pools, &local.weapon_pools)
    };
    let last_sync_time = match (local.last_sync_time, remote.last_sync_time) {
        (Some(a), Some(b)) => Some(a.max(b)),
        (Some(a), None) => Some(a),
        (None, Some(b)) => Some(b),
        (None, None) => None,
    };
    let metadata_merged =
        pools != remote.pools || (game != GAME_ARKNIGHTS && weapon_pools != remote.weapon_pools);

    CompareOutcome {
        merged: LocalGachaData {
            last_sync_time,
            pools,
            records,
            weapon_pools,
            weapon_records,
        },
        local_only_records: local_only,
        local_only_weapon_records: local_only_weapon,
        remote_only_records: remote_only,
        remote_only_weapon_records: remote_only_weapon,
        conflicts,
        metadata_merged,
    }
}

/// 本地角色在云端尚未有记录时，可直接上传本地数据。
pub fn has_local_data(data: &LocalGachaData) -> bool {
    !data.is_empty()
}
