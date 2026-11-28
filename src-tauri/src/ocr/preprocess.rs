use super::config::{INPUT_HEIGHT, INPUT_WIDTH};
use super::error::OcrError;
use image::imageops::{self, FilterType};
use image::{ImageReader, RgbImage, RgbaImage};
use std::path::Path;

/// 解码后的截图最大像素数（超过就拒绝，避免一次解码吃掉几百 MB）。
const MAX_IMAGE_PIXELS: u64 = 32_000_000;
/// 页脚候选区域的宽度占比。
///
/// 终末地分享图把「昵称 / UID」固定排在左下角的平板上，右侧只有光圈参数
/// （`f/32`、`22 mm`）与厂牌水印。取左半幅即可把昵称和 UID 圈进来，同时避开
/// 右侧那串高度容易误判成昵称的短文本（`16 mm` 只有两个字母，天然的陷阱）。
const FOOTER_WIDTH_RATIO: f32 = 0.50;
/// 平板检测失败时退回的固定高度占比（覆盖常见 1080p/1440p 分享图的页脚）。
const FOOTER_DEFAULT_HEIGHT_RATIO: f32 = 0.16;
/// 页脚带最多占画面高度的比例。超过说明检测到的只是「整片纯色画面」而不是
/// 页脚平板（夜景、纯色 UI 一大片都是同一种颜色），此时退回固定高度。
const FOOTER_MAX_HEIGHT_RATIO: f32 = 0.22;
/// 页脚带最少占画面高度的比例，低于它说明压根没有页脚。
const FOOTER_MIN_HEIGHT_RATIO: f32 = 0.03;
/// 与所在行背景的亮度差达到多少才算「文字墨迹」。
const TEXT_CONTRAST_THRESHOLD: u16 = 32;
/// 判断某一行是否仍属于页脚平板时允许的亮度容差。
const PLATE_TOLERANCE: u16 = 14;
/// 一行里至少这么大比例与平板底色一致，才算「这一行还是平板」。
const PLATE_MIN_MATCH_RATIO: f32 = 0.90;
/// 页脚里最多识别几行（页脚只有昵称 + UID，留一点余量给合并/拆分的行）。
pub const MAX_FOOTER_LINES: usize = 6;
/// 全图回退时最多识别几行：每一行都要跑一次推理，上限压住最坏耗时。
pub const MAX_FULL_LINES: usize = 8;
/// 丢弃过窄的墨迹块（分隔线、光标、图标碎片）。
const MIN_LINE_WIDTH: u32 = 6;
/// 丢弃过矮的墨迹块（抗锯齿噪点）。
const MIN_LINE_HEIGHT: u32 = 6;

/// 一行文本在**原图**里的像素范围。
///
/// 解析层要靠它算「离 UID 最近」：OCR 出来的文字只有在图上确实挨着 UID，
/// 才有资格被当成昵称，否则整张 HUD 里任何一个单词都可能被选中。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct LineBounds {
    pub x0: u32,
    pub y0: u32,
    pub x1: u32,
    pub y1: u32,
}

impl LineBounds {
    pub fn center(&self) -> (f32, f32) {
        (
            (self.x0 as f32 + self.x1 as f32) / 2.0,
            (self.y0 as f32 + self.y1 as f32) / 2.0,
        )
    }

    /// 两个文本块中心点的直线距离（像素）。
    pub fn distance_to(&self, other: &Self) -> f32 {
        let (ax, ay) = self.center();
        let (bx, by) = other.center();
        ((ax - bx).powi(2) + (ay - by).powi(2)).sqrt()
    }

    /// 该文本块是否落在画面的左下角（页脚所在象限）。
    pub fn is_bottom_left(&self, width: u32, height: u32) -> bool {
        if width == 0 || height == 0 {
            return false;
        }
        let (cx, cy) = self.center();
        cx <= width as f32 * 0.5 && cy >= height as f32 * 0.8
    }
}

/// 一条待识别的文本行：裁好的图 + 它在原图里的位置。
pub struct ScreenshotLine {
    pub image: RgbImage,
    pub bounds: LineBounds,
}

/// 已解码的截图。
///
/// 只解码一次、只保留 RGBA 原图：先按页脚裁剪做识别，页脚拿不到 UID 再回退
/// 到整图，两条路径共用同一份像素，不必重复读盘解码。
pub struct ScreenshotImage {
    image: RgbaImage,
    width: u32,
    height: u32,
}

impl ScreenshotImage {
    pub fn open(path: &Path) -> Result<Self, OcrError> {
        let decoded = ImageReader::open(path)?.with_guessed_format()?.decode()?;
        let (width, height) = (decoded.width(), decoded.height());
        if width == 0 || height == 0 {
            return Err(OcrError::InvalidImage(
                "image dimensions must be non-zero".to_string(),
            ));
        }
        if u64::from(width) * u64::from(height) > MAX_IMAGE_PIXELS {
            return Err(OcrError::InvalidImage(
                "image exceeds the 32-megapixel OCR limit".to_string(),
            ));
        }

        Ok(Self {
            image: decoded.to_rgba8(),
            width,
            height,
        })
    }

    pub fn dimensions(&self) -> (u32, u32) {
        (self.width, self.height)
    }

    /// 左下角页脚里的文本行。
    ///
    /// 绝大多数截图走这条路径：只裁一道窄带，一两次推理就能拿到昵称和 UID。
    pub fn footer_lines(&self) -> Vec<ScreenshotLine> {
        let (x, y, width, height) = self.footer_rect();
        let crop = imageops::crop_imm(&self.image, x, y, width, height).to_image();
        let rgb = composite_alpha(&crop);
        segment_text_lines(&rgb, x, y, MAX_FOOTER_LINES)
    }

    /// 整图文本行（页脚识别失败时的回退路径）。
    pub fn full_lines(&self) -> Vec<ScreenshotLine> {
        let rgb = composite_alpha(&self.image);
        segment_text_lines(&rgb, 0, 0, MAX_FULL_LINES)
    }

    /// 页脚区域：左下角、贴着底边的一条窄带。
    ///
    /// 优先按「平板底色」检测上边界，这样不同分辨率的分享图都能自适应；
    /// 检测不可信时退回固定高度占比。
    fn footer_rect(&self) -> (u32, u32, u32, u32) {
        let band_width = ((self.width as f32 * FOOTER_WIDTH_RATIO).ceil() as u32)
            .max(1)
            .min(self.width);
        let default_height = ((self.height as f32 * FOOTER_DEFAULT_HEIGHT_RATIO).ceil() as u32)
            .max(2)
            .min(self.height);

        let detected_top = self
            .bottom_plate_color(band_width)
            .and_then(|plate| self.footer_plate_top(band_width, plate));

        let top = match detected_top {
            Some(top) => {
                let band_height = self.height.saturating_sub(top);
                let ratio = band_height as f32 / self.height as f32;
                if ratio >= FOOTER_MIN_HEIGHT_RATIO && ratio <= FOOTER_MAX_HEIGHT_RATIO {
                    top
                } else {
                    self.height.saturating_sub(default_height)
                }
            }
            None => self.height.saturating_sub(default_height),
        };

        (0, top, band_width, self.height.saturating_sub(top))
    }

    /// 采样画面最底部几行的平均颜色，作为「页脚平板底色」。
    fn bottom_plate_color(&self, band_width: u32) -> Option<[u8; 3]> {
        if self.height == 0 || band_width == 0 {
            return None;
        }
        let step_x = (band_width / 256).max(1) as usize;
        let rows = self.height.min(3);
        let mut sums = [0_u64; 3];
        let mut count = 0_u64;
        for offset in 0..rows {
            let y = self.height - 1 - offset;
            for x in (0..band_width).step_by(step_x) {
                let pixel = self.image.get_pixel(x, y);
                if pixel[3] < 200 {
                    continue;
                }
                for channel in 0..3 {
                    sums[channel] += u64::from(pixel[channel]);
                }
                count += 1;
            }
        }
        if count == 0 {
            return None;
        }
        Some([
            (sums[0] / count) as u8,
            (sums[1] / count) as u8,
            (sums[2] / count) as u8,
        ])
    }

    /// 自底向上找出「仍是页脚平板」的最上面一行。
    fn footer_plate_top(&self, band_width: u32, plate: [u8; 3]) -> Option<u32> {
        let step_x = (band_width / 256).max(1) as usize;
        let mut top = None;
        for y in (0..self.height).rev() {
            let mut matched = 0_u32;
            let mut total = 0_u32;
            for x in (0..band_width).step_by(step_x) {
                let pixel = self.image.get_pixel(x, y);
                total += 1;
                if pixel[3] >= 200
                    && luma_distance([pixel[0], pixel[1], pixel[2]], plate) <= PLATE_TOLERANCE
                {
                    matched += 1;
                }
            }
            if total == 0 || (matched as f32) < PLATE_MIN_MATCH_RATIO * total as f32 {
                break;
            }
            top = Some(y);
        }
        top
    }
}

fn composite_alpha(image: &RgbaImage) -> RgbImage {
    let background = sample_edge_background(image);
    let mut output = RgbImage::new(image.width(), image.height());
    for (x, y, pixel) in image.enumerate_pixels() {
        let alpha = u32::from(pixel[3]);
        let inverse_alpha = 255 - alpha;
        let mut rgb = [0_u8; 3];
        for channel in 0..3 {
            rgb[channel] = ((u32::from(pixel[channel]) * alpha
                + u32::from(background[channel]) * inverse_alpha
                + 127)
                / 255) as u8;
        }
        output.put_pixel(x, y, image::Rgb(rgb));
    }
    output
}

fn sample_edge_background(image: &RgbaImage) -> [u8; 3] {
    let (width, height) = (image.width(), image.height());
    let step_x = (width / 256).max(1);
    let step_y = (height / 256).max(1);
    let mut sums = [0_u64; 3];
    let mut count = 0_u64;

    for x in (0..width).step_by(step_x as usize) {
        for y in [0, height - 1] {
            let pixel = image.get_pixel(x, y);
            if pixel[3] == 255 {
                for channel in 0..3 {
                    sums[channel] += u64::from(pixel[channel]);
                }
                count += 1;
            }
        }
    }
    for y in (0..height).step_by(step_y as usize) {
        for x in [0, width - 1] {
            let pixel = image.get_pixel(x, y);
            if pixel[3] == 255 {
                for channel in 0..3 {
                    sums[channel] += u64::from(pixel[channel]);
                }
                count += 1;
            }
        }
    }

    if count == 0 {
        [255, 255, 255]
    } else {
        [
            (sums[0] / count) as u8,
            (sums[1] / count) as u8,
            (sums[2] / count) as u8,
        ]
    }
}

/// 按行切出文本块。
///
/// 背景取**每一行自己的中位亮度**，而不是整块区域的统一底色：页脚窄带上方
/// 常常压着一条纯色的游戏画面（夜景、黑边），用统一底色会把整条暗带判成
/// 一片墨迹。逐行中位数天然把「整行都是同一种颜色」的行视为无文字。
fn segment_text_lines(
    image: &RgbImage,
    origin_x: u32,
    origin_y: u32,
    max_lines: usize,
) -> Vec<ScreenshotLine> {
    let width = image.width();
    let height = image.height();
    if width == 0 || height == 0 {
        return Vec::new();
    }
    let min_row_pixels = ((width as f32 * 0.01).ceil() as u32)
        .max(2)
        .min(width);

    let medians = (0..height)
        .map(|y| row_median_luma(image, y))
        .collect::<Vec<_>>();
    let counts = (0..height)
        .map(|y| row_ink_count(image, y, medians[y as usize]))
        .collect::<Vec<_>>();

    let mut groups: Vec<(u32, u32, u64)> = Vec::new();
    let mut start = None;
    let mut last_active = 0_u32;
    let mut ink = 0_u64;
    for (y, count) in counts.iter().copied().enumerate() {
        let y = y as u32;
        if count >= min_row_pixels {
            if start.is_none() {
                start = Some(y);
                ink = 0;
            }
            last_active = y;
            ink += u64::from(count);
        } else if let Some(group_start) = start {
            if y > last_active + 1 {
                groups.push((group_start, last_active, ink));
                start = None;
            }
        }
    }
    if let Some(group_start) = start {
        groups.push((group_start, last_active, ink));
    }

    // 先按墨迹量取前 N 行：一屏 HUD 里真正有字的地方很少，墨迹最多的那几行
    // 就是「有内容的文本」，既避免在图标碎片上空转推理，也压住整图回退耗时。
    if groups.len() > max_lines {
        groups.sort_by_key(|(_, _, ink)| std::cmp::Reverse(*ink));
        groups.truncate(max_lines);
    }
    groups.sort_by_key(|(top, _, _)| *top);

    groups
        .into_iter()
        .filter_map(|(top, bottom, _)| {
            crop_text_line(
                image,
                top.saturating_sub(2),
                (bottom + 3).min(height),
                &medians,
                origin_x,
                origin_y,
            )
        })
        .collect()
}

/// 一行像素的中位亮度（直方图取中位数，避免对整行排序）。
fn row_median_luma(image: &RgbImage, y: u32) -> u8 {
    let mut histogram = [0_u32; 256];
    for x in 0..image.width() {
        histogram[luma(image.get_pixel(x, y).0) as usize] += 1;
    }
    let half = image.width() / 2;
    let mut seen = 0_u32;
    for (level, count) in histogram.iter().enumerate() {
        seen += *count;
        if seen > half {
            return level as u8;
        }
    }
    0
}

/// 一行里与背景亮度差达到阈值的像素数。
fn row_ink_count(image: &RgbImage, y: u32, background: u8) -> u32 {
    (0..image.width())
        .filter(|&x| {
            luma(image.get_pixel(x, y).0).abs_diff(background) as u16 >= TEXT_CONTRAST_THRESHOLD
        })
        .count() as u32
}

/// 把一组行裁成紧贴文字的图片，并换算回原图坐标。
fn crop_text_line(
    image: &RgbImage,
    top: u32,
    bottom: u32,
    medians: &[u8],
    origin_x: u32,
    origin_y: u32,
) -> Option<ScreenshotLine> {
    if bottom <= top {
        return None;
    }

    let mut left = image.width();
    let mut right = 0_u32;
    for y in top..bottom {
        let background = medians[y as usize];
        for x in 0..image.width() {
            if luma(image.get_pixel(x, y).0).abs_diff(background) as u16 >= TEXT_CONTRAST_THRESHOLD {
                left = left.min(x);
                right = right.max(x + 1);
            }
        }
    }

    if left == image.width() || right == 0 {
        return None;
    }
    let ink_width = right - left;
    let ink_height = bottom - top;
    if ink_width < MIN_LINE_WIDTH || ink_height < MIN_LINE_HEIGHT {
        return None;
    }

    let padded_left = left.saturating_sub(2);
    let padded_right = (right + 2).min(image.width());
    let padded_top = top.saturating_sub(1);
    let padded_bottom = (bottom + 1).min(image.height());
    let crop = imageops::crop_imm(
        image,
        padded_left,
        padded_top,
        padded_right - padded_left,
        padded_bottom - padded_top,
    )
    .to_image();

    Some(ScreenshotLine {
        image: crop,
        bounds: LineBounds {
            x0: origin_x + left,
            y0: origin_y + top,
            x1: origin_x + right,
            y1: origin_y + bottom,
        },
    })
}

fn luma(pixel: [u8; 3]) -> u8 {
    ((77_u32 * u32::from(pixel[0])
        + 150_u32 * u32::from(pixel[1])
        + 29_u32 * u32::from(pixel[2])
        + 128)
        >> 8) as u8
}

fn luma_distance(left: [u8; 3], right: [u8; 3]) -> u16 {
    u16::from(luma(left).abs_diff(luma(right)))
}

/// 预处理可调参数。
///
/// 模型固定（PP-OCRv5 mobile rec，输入 3×48×320），精度只能靠**喂给它的
/// 像素**改善。实测（21 张真实截图，见 `benchmark_preprocess_variants`）：
/// 只有对比度增强有收益，**放大倍数与留白都是负收益**——原因在几何上：
///
/// 页脚昵称是 ~104×17px，宽高比 6.1 → 缩到 48 高后宽 293，仍小于模型的
/// 320 宽上限，**没有被截断**；先整数放大再缩回来只是多一次重采样，等于
/// 增加模糊。所以这里只保留真正改变像素分布的那一项。
#[derive(Clone, Copy, Debug)]
pub struct PreprocessOptions {
    /// 对比度增强强度（1.0 = 关闭）。
    ///
    /// 以中灰为轴拉伸：页脚是浅底深字，拉伸让笔画更「黑」、底色更「白」，
    /// 模型对 `1`/`l`/`I`、`0`/`O` 这类形近字更容易分开。
    pub contrast: f32,
}

impl Default for PreprocessOptions {
    fn default() -> Self {
        Self {
            // 实测 1.3–2.0 全区间都能把 19/19 打满（关闭时 18/19），取 1.4
            // 留出余量：既远离 1.2 的失效边界，也不用把灰阶压得太硬。
            contrast: 1.4,
        }
    }
}

pub fn preprocess_line(
    line: &RgbImage,
    options: &PreprocessOptions,
) -> Result<Vec<f32>, OcrError> {
    if line.width() == 0 || line.height() == 0 {
        return Err(OcrError::InvalidImage(
            "text line dimensions must be non-zero".to_string(),
        ));
    }

    let ratio = line.width() as f64 / line.height() as f64;
    let resized_width = ((f64::from(INPUT_HEIGHT) * ratio).ceil() as u32)
        .max(1)
        .min(INPUT_WIDTH);
    let resized = imageops::resize(line, resized_width, INPUT_HEIGHT, FilterType::Triangle);
    let apply_contrast = (options.contrast - 1.0).abs() > f32::EPSILON;

    let plane = (INPUT_HEIGHT * INPUT_WIDTH) as usize;
    let mut tensor = vec![0.0_f32; 3 * plane];
    for y in 0..INPUT_HEIGHT {
        for x in 0..resized_width {
            let pixel = resized.get_pixel(x, y).0;
            let position = (y * INPUT_WIDTH + x) as usize;
            for (channel, rgb_channel) in [(0, 2), (1, 1), (2, 0)] {
                let mut value = f32::from(pixel[rgb_channel]);
                if apply_contrast {
                    value = ((value - 127.5) * options.contrast + 127.5).clamp(0.0, 255.0);
                }
                let normalized = value / 255.0;
                tensor[channel * plane + position] = (normalized - 0.5) / 0.5;
            }
        }
    }
    Ok(tensor)
}

#[cfg(test)]
mod tests {
    use super::{composite_alpha, preprocess_line, segment_text_lines};
    use crate::ocr::config::{INPUT_HEIGHT, INPUT_WIDTH};
    use image::{Rgb, RgbImage, RgbaImage};

    #[test]
    fn contrast_stretches_away_from_mid_gray() {
        // 中灰保持不变，暗的更深、亮的更亮：这是「形近字更容易分开」的来源。
        let options = super::PreprocessOptions { contrast: 2.0 };
        let mid = RgbImage::from_pixel(1, 1, Rgb([128, 128, 128]));
        let dark = RgbImage::from_pixel(1, 1, Rgb([100, 100, 100]));
        let light = RgbImage::from_pixel(1, 1, Rgb([160, 160, 160]));
        let plane = (INPUT_HEIGHT * INPUT_WIDTH) as usize;

        let mid_tensor = preprocess_line(&mid, &options).expect("preprocess mid");
        let dark_tensor = preprocess_line(&dark, &options).expect("preprocess dark");
        let light_tensor = preprocess_line(&light, &options).expect("preprocess light");

        // 中灰 ≈ 0（归一化后以 0 为轴），且暗的必须比亮的更负。
        assert!(mid_tensor[plane].abs() < 0.01);
        assert!(dark_tensor[plane] < mid_tensor[plane]);
        assert!(light_tensor[plane] > mid_tensor[plane]);
    }

    #[test]
    fn contrast_of_one_leaves_pixels_untouched() {
        let line = RgbImage::from_pixel(1, 1, Rgb([100, 100, 100]));
        let plane = (INPUT_HEIGHT * INPUT_WIDTH) as usize;
        let plain = preprocess_line(&line, &super::PreprocessOptions { contrast: 1.0 })
            .expect("preprocess");
        let expected = (100.0 / 255.0 - 0.5) / 0.5;
        assert!((plain[plane] - expected).abs() < 1e-6);
    }

    #[test]
    fn preprocessing_matches_bgr_nchw_normalization_and_padding() {
        let line = RgbImage::from_pixel(1, 1, image::Rgb([255, 0, 0]));
        let options = super::PreprocessOptions { contrast: 1.0 };
        let tensor = preprocess_line(&line, &options).expect("preprocess");
        let plane = (INPUT_HEIGHT * INPUT_WIDTH) as usize;
        assert_eq!(tensor.len(), 3 * plane);
        assert_eq!(tensor[0], -1.0);
        assert_eq!(tensor[plane], -1.0);
        assert_eq!(tensor[2 * plane], 1.0);
        assert_eq!(tensor[48], 0.0);
    }

    #[test]
    fn alpha_is_composited_over_the_opaque_edge_color() {
        let mut rgba = RgbaImage::from_pixel(2, 1, image::Rgba([0, 0, 0, 0]));
        rgba.put_pixel(0, 0, image::Rgba([20, 40, 60, 255]));
        rgba.put_pixel(1, 0, image::Rgba([220, 240, 255, 128]));
        let rgb = composite_alpha(&rgba);
        assert_eq!(rgb.get_pixel(0, 0).0, [20, 40, 60]);
        assert_eq!(rgb.get_pixel(1, 0).0, [120, 140, 158]);
    }

    #[test]
    fn transparent_image_uses_a_white_background() {
        let image = RgbaImage::from_pixel(1, 1, image::Rgba([0, 0, 0, 0]));
        assert_eq!(composite_alpha(&image).get_pixel(0, 0).0, [255, 255, 255]);
    }

    #[test]
    fn text_lines_are_split_at_the_blank_gap_and_tightly_cropped() {
        let mut image = RgbImage::from_pixel(113, 51, Rgb([255, 255, 255]));
        for y in 12..26 {
            for x in 22..92 {
                if (x + y) % 4 != 0 {
                    image.put_pixel(x, y, Rgb([20, 20, 20]));
                }
            }
        }
        for y in 32..44 {
            for x in 23..99 {
                if (x + y) % 3 != 0 {
                    image.put_pixel(x, y, Rgb([20, 20, 20]));
                }
            }
        }

        let lines = segment_text_lines(&image, 0, 0, 8);
        assert_eq!(lines.len(), 2);
        assert!(lines[0].image.width() < image.width());
        assert!(lines[1].image.width() < image.width());
        assert!(lines[0].image.height() < image.height() / 2);
        assert!(lines[1].image.height() < image.height() / 2);
        // 位置要换算回原图坐标：解析层靠它判断谁离 UID 最近。
        assert!(lines[0].bounds.y1 <= lines[1].bounds.y0);
        assert!(lines[0].bounds.x0 >= 18 && lines[0].bounds.x1 <= 96);
    }

    #[test]
    fn one_pixel_high_image_falls_back_to_one_region() {
        let image = RgbImage::from_pixel(1, 1, Rgb([255, 255, 255]));
        let lines = segment_text_lines(&image, 0, 0, 8);
        assert!(lines.is_empty());
    }

    #[test]
    fn flat_band_above_the_text_row_is_not_mistaken_for_ink() {
        // 上半是纯色暗带、下半是白色页脚：逐行中位背景不会把暗带判成文字。
        let mut image = RgbImage::from_pixel(200, 60, Rgb([24, 30, 36]));
        for y in 30..60 {
            for x in 0..200 {
                image.put_pixel(x, y, Rgb([252, 252, 252]));
            }
        }
        for y in 40..54 {
            for x in 20..120 {
                if (x + y) % 3 != 0 {
                    image.put_pixel(x, y, Rgb([16, 16, 16]));
                }
            }
        }

        let lines = segment_text_lines(&image, 0, 0, 8);
        assert_eq!(lines.len(), 1, "only the footer text row should be kept");
        assert!(lines[0].bounds.y0 >= 30);
    }

    #[test]
    fn line_bounds_distance_and_quadrant_helpers() {
        let nickname = super::LineBounds {
            x0: 40,
            y0: 1090,
            x1: 140,
            y1: 1110,
        };
        let uid = super::LineBounds {
            x0: 40,
            y0: 1112,
            x1: 160,
            y1: 1128,
        };
        let far_away = super::LineBounds {
            x0: 1800,
            y0: 200,
            x1: 1880,
            y1: 220,
        };
        assert!(nickname.distance_to(&uid) < nickname.distance_to(&far_away));
        assert!(uid.is_bottom_left(1920, 1183));
        assert!(!far_away.is_bottom_left(1920, 1183));
    }
}
