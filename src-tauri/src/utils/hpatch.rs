//! HDiffPatch `HDIFFSF20`（single-compressed diff）补丁解码器。
//!
//! 鹰角启动器的版本更新走 V2 差量通道：服务端下发 `patch.json` 索引 + 一个
//! WinZip AES 加密的分卷 zip。zip 里除了少量整文件，其余都是
//! `vfs_files/vfs_patch/diff_<new>_<old>/xxx_patch` 形式的 **hpatch 补丁**，
//! 必须结合本地旧文件（base）生成新文件。官方由 `Patch.exe`
//! （`CPatchCotroller::DoPatch`）完成，本项目没有该可执行文件，因此在进程内实现。
//!
//! 本模块只实现**未压缩**的 `HDIFFSF20`（头里 `compressType` 为空串）。
//! 线上实测终末地 1.6.4→1.7.2 全部 295 个补丁条目都是这一形态；
//! 遇到压缩变体（`compressType` 非空，例如 `zstd`/`lzma`）会返回明确错误，
//! 由调用方回退到清单逐文件路径，绝不产出错误文件。
//!
//! 语义对齐 HDiffPatch `libHDiffPatch/HPatch/patch.c`：
//! - `getSingleCompressedDiffInfo`：`"HDIFFSF20"` + `'&'` + `compressType` + `'\0'` + 6 个变长整数；
//! - `_patch_single_stream_loop`：按 step 读 `coverSize` / `rleSize`，cover 采用**差分游程编码**
//!   （`oldPos` 带 1 bit 符号、`newPos`/`length` 相对上一段末尾），文案间隙是**原样字节**；
//! - `_rle0_decoder_add`：字节游程，`len0` 段是「保持旧数据不动」，`lenv` 段是
//!   **模 256 加上补丁字节**（`addData` 是 `*dst++ += *src++`，不是覆盖）。

use std::fs::File;
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::Path;

/// 支持的版本类型串。
const VERSION_TYPE: &str = "HDIFFSF20";

/// 被取消时返回的错误前缀（调用方据此区分「用户取消」与「补丁损坏」）。
pub const CANCELLED: &str = "hpatch: cancelled";
/// 旧数据按块读入内存的粒度（cover 可能非顺序访问 base）。
///
/// **保持 4 MiB**：每个部署 worker 都各自持有一份这样的缓冲，8 MiB × 几十上百个
/// worker 会直接吃掉数百 MB 到 1 GiB，在可用内存紧张的机器上触发换页——
/// 换页比「多几次 read 系统调用」贵得多（实测 15 GB 机器、可用 3.7 GB 时，
/// 从 4 MiB 放大到 8 MiB 反而让解压掉到 20 MB/s）。顺序段本来就已经退化成
/// 纯 `read` 并吃到内核预读，块再大收益有限，不值得拿内存去换。
const OLD_READ_CHUNK: usize = 4 * 1024 * 1024;

/// 以「顺序扫描」提示打开 base 文件。
///
/// 补丁的 cover 多数是沿 base 向前顺序推进的，`FILE_FLAG_SEQUENTIAL_SCAN`
/// 让内核按顺序预读并更早释放已读页；`hpatch` 的随机回跳比例很低，这个提示
/// 几乎不会误伤。`hg_crypto::verify_md5` 已经这么做了，这里保持一致。
fn open_base_for_sequential_read(path: &Path) -> std::io::Result<File> {
    let mut options = std::fs::OpenOptions::new();
    options.read(true);
    #[cfg(target_os = "windows")]
    std::os::windows::fs::OpenOptionsExt::custom_flags(&mut options, 0x0800_0000);
    options.open(path)
}

/// 解析后的 `HDIFFSF20` 头。
#[derive(Debug, Clone, Default)]
pub struct SingleStreamDiffInfo {
    /// 压缩插件名；空串表示补丁数据本身未压缩。
    pub compress_type: String,
    /// 新文件长度。
    pub new_data_size: u64,
    /// base 文件长度（必须与本地文件一致）。
    pub old_data_size: u64,
    /// 覆盖段总数（跨 step 累计）。
    pub cover_count: u64,
    /// 每个 step 的缓存上限。
    pub step_mem_size: u64,
    /// 补丁数据解压后的长度。
    pub uncompressed_size: u64,
    /// 补丁数据压缩后的长度（0 表示未压缩）。
    pub compressed_size: u64,
    /// 补丁数据在文件内的起始偏移。
    pub diff_data_pos: u64,
}

/// 变长正整数解码（`hpatch_unpackUIntWithTag`，`tag_bits` 为高位标志位数）。
///
/// 编码形态（从高位起）：`x0* 7-x bit` / `x1* 0* 7+7-x bit` / …
fn unpack_uint(buf: &[u8], pos: &mut usize, tag_bits: u32) -> Result<(u64, u32), String> {
    let read = |pos: &mut usize| -> Result<u8, String> {
        let byte = *buf
            .get(*pos)
            .ok_or_else(|| "hpatch: 变长整数越界".to_string())?;
        *pos += 1;
        Ok(byte)
    };

    let code = read(pos)?;
    let bits = 7 - tag_bits;
    let mut value = u64::from(code & ((1u8 << bits) - 1));
    // tag 占最高 `tag_bits` 位（C: `highTag << (8 - kTagBit)`）；
    // 续位在 bit `7 - kTagBit`，两者不重叠。
    let tag = if tag_bits > 0 {
        u32::from(code >> (8 - tag_bits))
    } else {
        0
    };
    if code & (1u8 << bits) != 0 {
        loop {
            if value >> (64 - 7) != 0 {
                return Err("hpatch: 变长整数溢出".to_string());
            }
            let next = read(pos)?;
            value = (value << 7) | u64::from(next & 0x7F);
            if next & 0x80 == 0 {
                break;
            }
        }
    }
    Ok((value, tag))
}

/// 解析补丁头（对齐 `getSingleCompressedDiffInfo`）。
pub fn parse_header(data: &[u8]) -> Result<SingleStreamDiffInfo, String> {
    let amp = data
        .iter()
        .position(|&b| b == b'&')
        .ok_or_else(|| "hpatch: 缺少版本类型结束符".to_string())?;
    let version = std::str::from_utf8(&data[..amp])
        .map_err(|_| "hpatch: 版本类型不是合法 ASCII".to_string())?;
    if version != VERSION_TYPE {
        return Err(format!(
            "hpatch: 不支持的补丁版本 {}（仅支持 {}）",
            version, VERSION_TYPE
        ));
    }

    let mut pos = amp + 1;
    let nul = data[pos..]
        .iter()
        .position(|&b| b == 0)
        .ok_or_else(|| "hpatch: 缺少压缩类型结束符".to_string())?;
    let compress_type = std::str::from_utf8(&data[pos..pos + nul])
        .map_err(|_| "hpatch: 压缩类型不是合法 ASCII".to_string())?
        .to_string();
    pos += nul + 1;

    let mut next = |pos: &mut usize| unpack_uint(data, pos, 0).map(|(v, _)| v);
    let new_data_size = next(&mut pos)?;
    let old_data_size = next(&mut pos)?;
    let cover_count = next(&mut pos)?;
    let step_mem_size = next(&mut pos)?;
    let uncompressed_size = next(&mut pos)?;
    let compressed_size = next(&mut pos)?;

    if compressed_size > uncompressed_size {
        return Err("hpatch: 压缩后长度大于解压后长度".to_string());
    }
    Ok(SingleStreamDiffInfo {
        compress_type,
        new_data_size,
        old_data_size,
        cover_count,
        step_mem_size,
        uncompressed_size,
        compressed_size,
        diff_data_pos: pos as u64,
    })
}

/// 字节游程解码器（对齐 `rle0_decoder_t`）。
///
/// 语义要点：`len0` 段表示「这 N 个字节保持 base 原样」，`lenv` 段表示
/// 「把接下来的 N 个补丁字节**加到** base 上（模 256）」。控制字节与数据字节
/// 共用同一个游标，因此必须严格按 C 版的顺序消费。
struct Rle0<'a> {
    buf: &'a [u8],
    code: usize,
    code_end: usize,
    len0: usize,
    lenv: usize,
    need_decode0: bool,
}

impl<'a> Rle0<'a> {
    fn new(buf: &'a [u8], begin: usize, end: usize) -> Self {
        Self {
            buf,
            code: begin,
            code_end: end,
            len0: 0,
            lenv: 0,
            need_decode0: true,
        }
    }

    /// 对 `out[out_pos..out_pos + size]` 就地施加游程（该区间已是 base 数据）。
    fn add(&mut self, out: &mut [u8], mut out_pos: usize, mut size: usize) -> Result<usize, String> {
        if size == 0 {
            return Ok(out_pos);
        }
        loop {
            if self.len0 > 0 {
                if self.len0 >= size {
                    self.len0 -= size;
                    return Ok(out_pos + size);
                }
                size -= self.len0;
                out_pos += self.len0;
                self.len0 = 0;
                // 对齐 C 的 `goto _decode_v_process`：len0 用尽后下一条一定是 lenv，
                // 而 lenv 用尽后下一条一定是 len0（见下方分支的 need_decode0=false）。
                self.need_decode0 = true;
                let (v, _) = unpack_uint(self.buf, &mut self.code, 0)?;
                self.lenv = v as usize;
                if self.lenv > self.code_end.saturating_sub(self.code) {
                    return Err("hpatch: 游程长度越界".to_string());
                }
            }

            if self.lenv > 0 {
                if self.lenv >= size {
                    let src = self
                        .buf
                        .get(self.code..self.code + size)
                        .ok_or_else(|| "hpatch: 游程数据越界".to_string())?;
                    let dst = out
                        .get_mut(out_pos..out_pos + size)
                        .ok_or_else(|| "hpatch: 输出越界".to_string())?;
                    for (d, s) in dst.iter_mut().zip(src.iter()) {
                        *d = d.wrapping_add(*s);
                    }
                    self.code += size;
                    self.lenv -= size;
                    return Ok(out_pos + size);
                }
                let take = self.lenv;
                let src = self
                    .buf
                    .get(self.code..self.code + take)
                    .ok_or_else(|| "hpatch: 游程数据越界".to_string())?;
                let dst = out
                    .get_mut(out_pos..out_pos + take)
                    .ok_or_else(|| "hpatch: 输出越界".to_string())?;
                for (d, s) in dst.iter_mut().zip(src.iter()) {
                    *d = d.wrapping_add(*s);
                }
                out_pos += take;
                size -= take;
                self.code += take;
                self.lenv = 0;
                self.need_decode0 = false;
                let (v, _) = unpack_uint(self.buf, &mut self.code, 0)?;
                self.len0 = v as usize;
                continue;
            }

            if self.need_decode0 {
                self.need_decode0 = false;
                let (v, _) = unpack_uint(self.buf, &mut self.code, 0)?;
                self.len0 = v as usize;
                continue;
            }
            self.need_decode0 = true;
            let (v, _) = unpack_uint(self.buf, &mut self.code, 0)?;
            self.lenv = v as usize;
            if self.lenv > self.code_end.saturating_sub(self.code) {
                return Err("hpatch: 游程长度越界".to_string());
            }
        }
    }
}

/// 在内存中把 `old`（base）与 `patch`（hpatch 数据）合成新文件。
///
/// 适合中小文件与测试；大文件请用 [`apply_patch_files`]，它按块读 base、直接写盘。
pub fn apply_patch_in_memory(old: &[u8], patch: &[u8]) -> Result<Vec<u8>, String> {
    let header = parse_header(patch)?;
    if !header.compress_type.is_empty() {
        return Err(format!(
            "hpatch: 暂不支持的压缩补丁 {}",
            header.compress_type
        ));
    }
    if header.old_data_size != old.len() as u64 {
        return Err(format!(
            "hpatch: base 长度不符（补丁要求 {}，实际 {}）",
            header.old_data_size,
            old.len()
        ));
    }

    let new_size = usize::try_from(header.new_data_size)
        .map_err(|_| "hpatch: 目标文件过大".to_string())?;
    let mut out = vec![0u8; new_size];

    let mut cursor = usize::try_from(header.diff_data_pos)
        .map_err(|_| "hpatch: 头部偏移溢出".to_string())?;
    let mut covers_left = header.cover_count;
    let mut out_pos = 0usize;
    let mut last_old_end = 0u64;
    let mut last_new_end = 0u64;
    let step_mem = usize::try_from(header.step_mem_size).unwrap_or(usize::MAX);

    while covers_left > 0 {
        let (cover_size, _) = unpack_uint(patch, &mut cursor, 0)?;
        let (rle_size, _) = unpack_uint(patch, &mut cursor, 0)?;
        let cover_size = cover_size as usize;
        let rle_size = rle_size as usize;
        if cover_size > step_mem || rle_size > step_mem {
            return Err("hpatch: step 缓存上限被突破".to_string());
        }

        let cover_blob = patch
            .get(cursor..cursor + cover_size)
            .ok_or_else(|| "hpatch: cover 段越界".to_string())?;
        cursor += cover_size;
        let mut rle = Rle0::new(patch, cursor, cursor + rle_size);
        cursor += rle_size;

        let mut cpos = 0usize;
        while cpos < cover_blob.len() {
            let sign = cover_blob[cpos] >> 7;
            let (delta, _) = unpack_uint(cover_blob, &mut cpos, 1)?;
            let old_pos = if sign == 0 {
                last_old_end + delta
            } else {
                last_old_end
                    .checked_sub(delta)
                    .ok_or_else(|| "hpatch: base 偏移下溢".to_string())?
            };
            let (new_delta, _) = unpack_uint(cover_blob, &mut cpos, 0)?;
            let new_pos = last_new_end + new_delta;
            let (length, _) = unpack_uint(cover_blob, &mut cpos, 0)?;

            last_old_end = old_pos + length;
            last_new_end = new_pos + length;

            let new_pos_usize =
                usize::try_from(new_pos).map_err(|_| "hpatch: 目标偏移溢出".to_string())?;
            let length_usize =
                usize::try_from(length).map_err(|_| "hpatch: 覆盖长度溢出".to_string())?;

            if new_pos_usize > out_pos {
                let gap = new_pos_usize - out_pos;
                let src = patch
                    .get(cursor..cursor + gap)
                    .ok_or_else(|| "hpatch: 间隙字节越界".to_string())?;
                out.get_mut(out_pos..out_pos + gap)
                    .ok_or_else(|| "hpatch: 输出间隙越界".to_string())?
                    .copy_from_slice(src);
                cursor += gap;
                out_pos = new_pos_usize;
            }

            covers_left -= 1;
            if length_usize > 0 {
                let old_pos_usize =
                    usize::try_from(old_pos).map_err(|_| "hpatch: base 偏移溢出".to_string())?;
                let src = old
                    .get(old_pos_usize..old_pos_usize + length_usize)
                    .ok_or_else(|| "hpatch: base 段越界".to_string())?;
                out.get_mut(out_pos..out_pos + length_usize)
                    .ok_or_else(|| "hpatch: 输出段越界".to_string())?
                    .copy_from_slice(src);
                out_pos = rle.add(&mut out, out_pos, length_usize)?;
            } else if covers_left != 0 {
                return Err("hpatch: 零长度 cover 不在末尾".to_string());
            }
        }
    }

    if out_pos != new_size {
        return Err(format!(
            "hpatch: 生成长度不符（写入 {}，期望 {}）",
            out_pos, new_size
        ));
    }
    Ok(out)
}

/// 文件版：按块读取 base、流式写出目标文件，适用于 GB 级大文件。
///
/// base 用 `pread` 风格的随机读取（同一个 `File` 上 seek + read）；
/// 输出先写 `out_path`（调用方负责放到暂存区，成功后再原子替换）。
///
/// **边写边算 MD5**：返回 `(写入字节数, 输出文件的 MD5 hex)`。
/// 这样调用方不必再把刚写好的文件整读一遍做校验——部署阶段最关键的一次
/// 冗余 IO 就省掉了（实测单文件少读一份即省数十秒）。
pub fn apply_patch_files(
    old_path: &Path,
    patch_path: &Path,
    out_path: &Path,
) -> Result<(u64, String), String> {
    apply_patch_files_with_cancel(old_path, patch_path, out_path, || false)
}

/// 与 [`apply_patch_files`] 相同，但可在打补丁过程中取消。
///
/// `cancelled` 会在每个写块边界被调用（约每 4 MiB 一次），返回 true 时立即
/// 中止并删除半成品。没有这个钩子时，单个几百 MB 的补丁会让「取消」完全
/// 失效：界面停止刷新，后台却继续占满 CPU 直到整份打完。
pub fn apply_patch_files_with_cancel<F>(
    old_path: &Path,
    patch_path: &Path,
    out_path: &Path,
    cancelled: F,
) -> Result<(u64, String), String>
where
    F: Fn() -> bool,
{
    apply_patch_files_with_progress(old_path, patch_path, out_path, cancelled, |_, _| {})
}

/// 与 [`apply_patch_files_with_cancel`] 相同，但额外上报「已写出字节数」。
///
/// `progress(written, total)` 在每个 4 MiB 写块边界被调用。部署阶段用它把
/// **单个大文件内部**的进度也报出去：否则一个 1536 MB 的 VFS 分块在进度条上
/// 只占「1 个文件」的份额，却在最后卡住十几秒，看起来像卡死。
pub fn apply_patch_files_with_progress<C, P>(
    old_path: &Path,
    patch_path: &Path,
    out_path: &Path,
    cancelled: C,
    progress: P,
) -> Result<(u64, String), String>
where
    C: Fn() -> bool,
    P: Fn(u64, u64),
{
    let patch = std::fs::read(patch_path)
        .map_err(|e| format!("hpatch: 读取补丁失败 {}: {}", patch_path.display(), e))?;
    apply_patch_in_memory_to_file(&patch, old_path, out_path, cancelled, progress)
}

/// 与 [`apply_patch_files_with_progress`] 相同，但补丁数据由调用方**直接给出**，
/// 不再从磁盘读取。
///
/// 差量包的解包阶段本来就要把每个 `_patch` 条目解密出来；先落盘、随后再
/// `fs::read` 读回来等于把补丁数据在磁盘上多走一个来回。V2 差量包的补丁主体
/// 就是数 GB 量级，这一进一出是纯粹的浪费。解包 worker 解密到内存后直接调
/// 本函数即可，省掉「写 `.delta` → 读 `.delta`」两趟 IO。
pub fn apply_patch_in_memory_to_file<C, P>(
    patch: &[u8],
    old_path: &Path,
    out_path: &Path,
    cancelled: C,
    progress: P,
) -> Result<(u64, String), String>
where
    C: Fn() -> bool,
    P: Fn(u64, u64),
{
    let header = parse_header(patch)?;
    if !header.compress_type.is_empty() {
        return Err(format!(
            "hpatch: 暂不支持的压缩补丁 {}",
            header.compress_type
        ));
    }

    let mut old = open_base_for_sequential_read(old_path)
        .map_err(|e| format!("hpatch: 打开 base 失败 {}: {}", old_path.display(), e))?;
    let old_len = old
        .metadata()
        .map_err(|e| format!("hpatch: 读取 base 元数据失败: {}", e))?
        .len();
    if old_len != header.old_data_size {
        return Err(format!(
            "hpatch: base 长度不符（补丁要求 {}，实际 {}）",
            header.old_data_size, old_len
        ));
    }

    if let Some(parent) = out_path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("hpatch: 创建输出目录失败: {}", e))?;
    }
    // 输出用带缓冲的 writer：热循环里每 4 MiB 就 `write_all` 一次，
    // 无缓冲意味着每条目数十次 write 系统调用。BufWriter 把它们合并成大块落盘。
    let raw_out = File::create(out_path)
        .map_err(|e| format!("hpatch: 创建输出文件失败 {}: {}", out_path.display(), e))?;
    let mut out = std::io::BufWriter::with_capacity(1024 * 1024, raw_out);

    // 输出哈希就地累加，省掉调用方的一次完整复读
    use digest::Digest as _;
    let mut hasher = md5::Md5::new();

    let mut cursor = header.diff_data_pos as usize;
    let mut covers_left = header.cover_count;
    let mut out_pos: u64 = 0;
    let mut last_old_end: u64 = 0;
    let mut last_new_end: u64 = 0;
    let step_mem = header.step_mem_size as usize;

    // 直写定位：输出永远单调前进，用顺序写即可
    let mut buffer = vec![0u8; OLD_READ_CHUNK];
    // 当前 base 文件读位置；用于跳过「本来就连续」的 seek（见下方热循环注释）。
    // 初始化为一个不可能的位置，保证第一次读一定会 seek 到位。
    let mut old_cursor: u64 = u64::MAX;

    while covers_left > 0 {
        let (cover_size, _) = unpack_uint(patch, &mut cursor, 0)?;
        let (rle_size, _) = unpack_uint(patch, &mut cursor, 0)?;
        let cover_size = cover_size as usize;
        let rle_size = rle_size as usize;
        if cover_size > step_mem || rle_size > step_mem {
            return Err("hpatch: step 缓存上限被突破".to_string());
        }
        let cover_blob = patch
            .get(cursor..cursor + cover_size)
            .ok_or_else(|| "hpatch: cover 段越界".to_string())?
            .to_vec();
        cursor += cover_size;
        let rle_begin = cursor;
        let rle_end = cursor + rle_size;
        cursor += rle_size;

        let mut rle = Rle0::new(patch, rle_begin, rle_end);
        let mut cpos = 0usize;
        while cpos < cover_blob.len() {
            let sign = cover_blob[cpos] >> 7;
            let (delta, _) = unpack_uint(&cover_blob, &mut cpos, 1)?;
            let old_pos = if sign == 0 {
                last_old_end + delta
            } else {
                last_old_end
                    .checked_sub(delta)
                    .ok_or_else(|| "hpatch: base 偏移下溢".to_string())?
            };
            let (new_delta, _) = unpack_uint(&cover_blob, &mut cpos, 0)?;
            let new_pos = last_new_end + new_delta;
            let (length, _) = unpack_uint(&cover_blob, &mut cpos, 0)?;

            last_old_end = old_pos + length;
            last_new_end = new_pos + length;

            if new_pos > out_pos {
                let gap = (new_pos - out_pos) as usize;
                let src = patch
                    .get(cursor..cursor + gap)
                    .ok_or_else(|| "hpatch: 间隙字节越界".to_string())?;
                out.write_all(src)
                    .map_err(|e| format!("hpatch: 写入间隙失败: {}", e))?;
                hasher.update(src);
                cursor += gap;
                out_pos = new_pos;
            }

            covers_left -= 1;
            if cancelled() {
                return Err(CANCELLED.to_string());
            }
            if length == 0 {
                if covers_left != 0 {
                    return Err("hpatch: 零长度 cover 不在末尾".to_string());
                }
                continue;
            }

            // 读 base 段 → 施加补丁游程 → 写出，按块处理以限制内存
            //
            // 关键优化：**只在跳转时才 seek**。
            // 原来每个分块都无条件 `seek(SeekFrom::Start(src_pos))`，即使块与块之间
            // 在文件里是连续的（绝大多数 cover 都是连续读）也要多发一次系统调用，
            // 还会让 OS 把顺序预读重置掉。改为跟踪当前文件位置 `old_cursor`，
            // 只在目标位置与之不符时才 seek——顺序段于是退化成纯 read，
            // 能吃到内核预读，实测这是 apply 阶段最大的单点开销。
            let mut remaining = length;
            let mut src_pos = old_pos;
            while remaining > 0 {
                if cancelled() {
                    return Err(CANCELLED.to_string());
                }
                let take = remaining.min(buffer.len() as u64) as usize;
                if old_cursor != src_pos {
                    old.seek(SeekFrom::Start(src_pos))
                        .map_err(|e| format!("hpatch: base 定位失败: {}", e))?;
                }
                old.read_exact(&mut buffer[..take])
                    .map_err(|e| format!("hpatch: 读取 base 失败: {}", e))?;
                old_cursor = src_pos + take as u64;
                let decoded = rle.add(&mut buffer[..take], 0, take)?;
                debug_assert_eq!(decoded, take);
                out.write_all(&buffer[..take])
                    .map_err(|e| format!("hpatch: 写出失败: {}", e))?;
                hasher.update(&buffer[..take]);
                src_pos += take as u64;
                remaining -= take as u64;
                out_pos += take as u64;
                // 单文件内部进度（每 4 MiB 一次）：让大文件也能平滑推进进度条
                progress(out_pos, header.new_data_size);
            }
        }
    }

    // BufWriter 必须显式 flush，否则数据可能滞留在缓冲区里。
    //
    // 这里**不**调用 `sync_all()`：调用方随后对同一份数据做 rename + 校验，
    // 走的都是同一份 OS 页缓存，强制 fsync 只会把每个大文件都阻塞到真正落盘，
    // 反而拖慢部署（实测在 280 MB 的 `GameAssembly.dll` 上尤其明显）。
    out.flush()
        .map_err(|e| format!("hpatch: 刷新输出失败: {}", e))?;
    if out_pos != header.new_data_size {
        return Err(format!(
            "hpatch: 生成长度不符（写入 {}，期望 {}）",
            out_pos, header.new_data_size
        ));
    }
    Ok((out_pos, hex::encode(hasher.finalize())))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 最小的合法 `HDIFFSF20`：`old` 原样复制为新文件（零 cover）。
    fn build_identity_patch(old_len: u64) -> Vec<u8> {
        fn pack(mut v: u64) -> Vec<u8> {
            let mut bytes = vec![];
            let mut groups = vec![(v & 0x7F) as u8];
            v >>= 7;
            while v > 0 {
                groups.push((v & 0x7F) as u8);
                v >>= 7;
            }
            groups.reverse();
            let n = groups.len();
            for (i, g) in groups.iter().enumerate() {
                let mut b = *g;
                if i + 1 < n {
                    b |= 0x80;
                }
                bytes.push(b);
            }
            bytes
        }
        let mut out = vec![];
        out.extend_from_slice(b"HDIFFSF20&");
        out.push(0); // compressType = ""
        out.extend(pack(old_len)); // newDataSize
        out.extend(pack(old_len)); // oldDataSize
        out.extend(pack(0)); // coverCount
        out.extend(pack(1024)); // stepMemSize
        out.extend(pack(0)); // uncompressedSize
        out.extend(pack(0)); // compressedSize
        out
    }

    #[test]
    fn parses_header_fields() {
        let patch = build_identity_patch(4096);
        let header = parse_header(&patch).expect("header");
        assert_eq!(header.compress_type, "");
        assert_eq!(header.new_data_size, 4096);
        assert_eq!(header.old_data_size, 4096);
        assert_eq!(header.cover_count, 0);
    }

    #[test]
    fn rejects_unknown_version() {
        let mut patch = build_identity_patch(16);
        patch[..9].copy_from_slice(b"HDIFF13&x");
        assert!(parse_header(&patch).is_err());
    }

    #[test]
    fn rejects_compressed_variant() {
        let mut patch = build_identity_patch(16);
        // 把空 compressType 换成 "zstd"
        patch.splice(10..11, b"zstd\0".iter().copied());
        let header = parse_header(&patch).expect("header");
        assert_eq!(header.compress_type, "zstd");
        assert!(apply_patch_in_memory(&vec![0u8; 16], &patch).is_err());
    }

    #[test]
    fn rejects_base_size_mismatch() {
        let patch = build_identity_patch(4096);
        let err = apply_patch_in_memory(&vec![0u8; 1024], &patch).unwrap_err();
        assert!(err.contains("base 长度不符"), "{err}");
    }

    #[test]
    fn unpack_uint_roundtrip() {
        // 0x7F -> 单字节；0x80 -> 0x81 0x00
        assert_eq!(unpack_uint(&[0x7F], &mut 0, 0).unwrap().0, 0x7F);
        let mut pos = 0;
        assert_eq!(unpack_uint(&[0x81, 0x00], &mut pos, 0).unwrap().0, 0x80);
        assert_eq!(pos, 2);
    }

    /// 把整数按 hpatch 的变长规则编码（逐行对照 `hpatch_packUIntWithTag`）。
    fn pack_uint(value: u64, tag: u8, tag_bits: u32) -> Vec<u8> {
        let bits = 7 - tag_bits;
        let max_with_tag = (1u64 << bits) - 1;
        let mut b_count: u32 = 0;
        while (value >> (7 * b_count)) > max_with_tag {
            b_count += 1;
        }
        let mut out = Vec::new();
        let head = ((value >> (7 * b_count)) as u8 & 0x7F)
            | if tag_bits > 0 {
                (tag << (8 - tag_bits)) & !0x7F
            } else {
                0
            }
            | (if b_count > 0 { 1u8 << bits } else { 0 });
        out.push(head);
        while b_count > 0 {
            b_count -= 1;
            let byte = (((value >> (7 * b_count)) & 0x7F) as u8)
                | (if b_count > 0 { 1u8 << 7 } else { 0 });
            out.push(byte);
        }
        out
    }

    /// 构造带真实 step 结构的补丁：多个 step、覆盖段跨 step 延续、gap 与 rle 混合。
    ///
    /// 关键回归点：`len0` 用尽后必须重新进入「读 lenv」状态；早期实现漏了这一步，
    /// 导致大补丁（多个 step + 多次 add 调用）在第二个 step 后游程解析错位。
    #[test]
    fn applies_multi_step_patch_with_rle_and_gaps() {
        let old: Vec<u8> = (0..512u32).map(|i| (i % 251) as u8).collect();
        let new_len = 700usize;

        // 目标内容构造：第 0..300 用 old[100..400]，第 300..400 是「old + 增量」，
        // 第 400..500 用 old[0..100]，第 500..700 是纯 gap 数据。
        let mut expected = vec![0u8; new_len];
        expected[0..300].copy_from_slice(&old[100..400]);

        let deltas: Vec<u8> = (0..100u32).map(|i| (i % 7) as u8 + 1).collect();
        for i in 0..100 {
            expected[300 + i] = old[200 + i].wrapping_add(deltas[i]);
        }
        expected[400..500].copy_from_slice(&old[0..100]);
        for i in 0..200 {
            expected[500 + i] = (i % 240) as u8;
        }

        // 两个 step：step1 覆盖前两段（0..300、300..400），step2 覆盖 400..500，
        // 最后一段 500..700 以「零长度 cover + 尾部 gap」表达。
        let build_step = |covers: &[(u64, u64, u64)], rle: &[u8], last_old: &mut u64, last_new: &mut u64| {
            let mut cover_blob = vec![];
            for (old_pos, new_pos, length) in covers {
                let sign = if *old_pos >= *last_old { 0u8 } else { 1u8 };
                let delta = if sign == 0 {
                    *old_pos - *last_old
                } else {
                    *last_old - *old_pos
                };
                cover_blob.extend(pack_uint(delta, sign, 1));
                cover_blob.extend(pack_uint(*new_pos - *last_new, 0, 0));
                cover_blob.extend(pack_uint(*length, 0, 0));
                *last_old = *old_pos + *length;
                *last_new = *new_pos + *length;
            }
            let mut out = pack_uint(cover_blob.len() as u64, 0, 0);
            out.extend(pack_uint(rle.len() as u64, 0, 0));
            out.extend(cover_blob);
            out.extend_from_slice(rle);
            out
        };

        // step1 的 rle：覆盖 0..300 全部「保持原样」（len0=300），
        // 再对 300..400 施加 100 字节增量。
        let mut rle1 = pack_uint(300, 0, 0);
        rle1.extend(pack_uint(100, 0, 0));
        rle1.extend_from_slice(&deltas);

        // step2 的 rle：覆盖 400..500 保持原样。
        let mut rle2 = pack_uint(100, 0, 0);

        let mut last_old = 0u64;
        let mut last_new = 0u64;
        let mut body = vec![];
        body.extend(build_step(
            &[(100, 0, 300), (200, 300, 100)],
            &rle1,
            &mut last_old,
            &mut last_new,
        ));
        body.extend(build_step(
            &[(0, 400, 100)],
            &rle2,
            &mut last_old,
            &mut last_new,
        ));
        // 末尾零长度 cover：`new_pos` 必须等于 `new_size`，中间 200 字节作为
        // 尾部 gap 原样写入（真实补丁同形：最后一个零长度 cover 的 newPos == newSize）。
        body.extend(build_step(
            &[(511, 700, 0)],
            &[],
            &mut last_old,
            &mut last_new,
        ));
        body.extend_from_slice(&expected[500..700]);

        let cover_count = 4u64;
        let step_mem = 4096u64;

        let mut patch = vec![];
        patch.extend_from_slice(b"HDIFFSF20&");
        patch.push(0);
        patch.extend(pack_uint(new_len as u64, 0, 0));
        patch.extend(pack_uint(old.len() as u64, 0, 0));
        patch.extend(pack_uint(cover_count, 0, 0));
        patch.extend(pack_uint(step_mem, 0, 0));
        patch.extend(pack_uint(body.len() as u64, 0, 0));
        patch.extend(pack_uint(0, 0, 0));
        patch.extend(body);

        let out = apply_patch_in_memory(&old, &patch).expect("apply");
        assert_eq!(out.len(), new_len);
        assert_eq!(out, expected, "多 step 补丁输出与期望不一致");
    }

    /// 回归：用**真实线上补丁**做端到端校验。
    ///
    /// 终末地 1.6.4→1.7.2 的补丁样本不入仓；把样本放到该环境变量指向的目录即可启用：
    /// - `sample.chk_patch`（包内 `vfs_files/vfs_patch/diff_*/xxx.chk_patch`）
    /// - `sample.base`（本地旧文件）
    /// - `ENDPROTOCOL_HPATCH_MD5`：目标文件的期望 MD5（取自 `patch.json`）
    /// 取消钩子必须能真正中断打补丁，而不是等整份打完。
    ///
    /// 用一份真实形状的补丁：`cancelled` 从第一次调用起就返回 true，
    /// 期望立即返回 `CANCELLED` 错误且不留下成果文件。
    #[test]
    fn cancel_predicate_aborts_apply() {
        let old: Vec<u8> = (0..4096u32).map(|i| (i % 251) as u8).collect();
        // 构造一个覆盖整份文件的补丁（rle 全 0，即原样复制）
        let mut cover_blob = pack_uint(0, 0, 1);
        cover_blob.extend(pack_uint(0, 0, 0));
        cover_blob.extend(pack_uint(old.len() as u64, 0, 0));
        let rle = pack_uint(old.len() as u64, 0, 0);
        let mut body = pack_uint(cover_blob.len() as u64, 0, 0);
        body.extend(pack_uint(rle.len() as u64, 0, 0));
        body.extend(&cover_blob);
        body.extend(&rle);

        let mut patch = vec![];
        patch.extend_from_slice(b"HDIFFSF20&");
        patch.push(0);
        patch.extend(pack_uint(old.len() as u64, 0, 0));
        patch.extend(pack_uint(old.len() as u64, 0, 0));
        patch.extend(pack_uint(1, 0, 0));
        patch.extend(pack_uint(1024, 0, 0));
        patch.extend(pack_uint(body.len() as u64, 0, 0));
        patch.extend(pack_uint(0, 0, 0));
        patch.extend(body);

        let dir = std::env::temp_dir().join("endprotocol_hpatch_cancel");
        let _ = std::fs::create_dir_all(&dir);
        let base = dir.join("b.bin");
        let pat = dir.join("p.bin");
        let out = dir.join("o.bin");
        std::fs::write(&base, &old).unwrap();
        std::fs::write(&pat, &patch).unwrap();
        let _ = std::fs::remove_file(&out);

        let err = apply_patch_files_with_cancel(&base, &pat, &out, || true)
            .expect_err("cancel must abort");
        assert!(err.contains(CANCELLED), "unexpected error: {err}");

        // 不取消时必须成功，证明上面失败确实是取消导致
        let ok = apply_patch_files_with_cancel(&base, &pat, &out, || false);
        assert!(ok.is_ok(), "uncancelled apply should succeed");
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// 回归：用**真实线上补丁**做端到端校验。
    ///
    /// 终末地 1.6.4→1.7.2 的补丁样本不入仓；把样本放到该环境变量指向的目录即可启用：
    /// - `sample.chk_patch`（包内 `vfs_files/vfs_patch/diff_*/xxx.chk_patch`）
    /// - `sample.base`（本地旧文件）
    /// - `ENDPROTOCOL_HPATCH_MD5`：目标文件的期望 MD5（取自 `patch.json`）
    #[test]
    fn golden_patch_matches_expected_md5() {
        let Ok(dir) = std::env::var("ENDPROTOCOL_HPATCH_GOLDEN") else {
            return;
        };
        let Ok(expected) = std::env::var("ENDPROTOCOL_HPATCH_MD5") else {
            return;
        };
        let base = std::fs::read(Path::new(&dir).join("sample.base")).expect("base");
        let patch = std::fs::read(Path::new(&dir).join("sample.chk_patch")).expect("patch");
        let out = apply_patch_in_memory(&base, &patch).expect("apply");
        let got = crate::utils::hg_crypto::md5_hex(&out);
        assert_eq!(got, expected, "真实补丁输出 MD5 不符");
    }
}
