use super::domain::categories::{EULJI_CATEGORIES, GAPJI_CATEGORIES};
use super::domain::photodate::{build_date_maps, effective_photo_date};
use super::export::build_export_filename_ext;
use super::photos::{
    apply_clockwise_rotation, apply_exif_orientation, check_dimensions_and_decode,
    extract_exif_meta,
};
use super::repo::{api_err, get_month, get_site, safe_photo_delete_path};
use super::signature::{is_default_adj, parse_adj, safe_signature_path};
use image::codecs::jpeg::JpegEncoder;
use image::imageops::FilterType;
use image::{DynamicImage, GenericImageView, ImageFormat, RgbImage};
use rust_xlsxwriter::{
    Color, Format, FormatAlign, FormatBorder, Image as XlsxImage, Workbook, Worksheet,
};
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::io::Cursor;
use std::path::Path;

const FONT_NAME: &str = "굴림체";
const COLOR_HEADER_BG: Color = Color::RGB(0xF2F2F2);
const COLOR_SUBTOTAL_BG: Color = Color::RGB(0xFAFAFA);
const COLOR_TOTAL_BG: Color = Color::RGB(0xEEEEEE);
const COLOR_RED_TEXT: Color = Color::RGB(0xD32F2F);

fn format_krw_str(val: i64) -> String {
    let neg = val < 0;
    let digits = val.abs().to_string();
    let mut out = String::new();
    for (idx, ch) in digits.chars().rev().enumerate() {
        if idx > 0 && idx % 3 == 0 {
            out.push(',');
        }
        out.push(ch);
    }
    let formatted: String = out.chars().rev().collect();
    if neg {
        format!("-₩{}", formatted)
    } else {
        format!("₩{}", formatted)
    }
}

fn format_ym_ko(ym: &str) -> (i32, u32, String) {
    let mut parts = ym.split('-');
    let y = parts.next().and_then(|s| s.parse::<i32>().ok()).unwrap_or(2026);
    let m = parts.next().and_then(|s| s.parse::<u32>().ok()).unwrap_or(1);
    (y, m, format!("{}년 {}월", y, m))
}

fn format_written_date_ko(written_date: &str, ym: &str) -> String {
    let (y, m, _) = format_ym_ko(ym);
    let s = written_date.trim();
    let mut parts = s.split(|c| c == '-' || c == '.' || c == '/');
    if let (Some(ys), Some(ms), Some(ds)) = (parts.next(), parts.next(), parts.next()) {
        if let (Ok(yi), Ok(mi), Ok(di)) = (ys.parse::<i32>(), ms.parse::<u32>(), ds.parse::<u32>()) {
            return format!("{} 년   {}월   {}일", yi, mi, di);
        }
    }
    let last_day = match m {
        2 => {
            if (y % 4 == 0 && y % 100 != 0) || (y % 400 == 0) {
                29
            } else {
                28
            }
        }
        4 | 6 | 9 | 11 => 30,
        _ => 31,
    };
    format!("{} 년   {}월   {}일", y, m, last_day)
}

fn format_item_date_ko(used_date: &str) -> String {
    let s = used_date.trim();
    let mut parts = s.split(|c| c == '-' || c == '.' || c == '/');
    let _y = parts.next();
    if let (Some(ms), Some(ds)) = (parts.next(), parts.next()) {
        if let (Ok(mi), Ok(di)) = (ms.parse::<u32>(), ds.parse::<u32>()) {
            return format!("{}월 {}일", mi, di);
        }
    }
    s.to_string()
}

fn single_line_name(raw: &str) -> String {
    raw.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn base_format(size: f64) -> Format {
    Format::new().set_font_name(FONT_NAME).set_font_size(size)
}

fn map_xlsx_err(e: rust_xlsxwriter::XlsxError) -> String {
    api_err(500, format!("엑셀 생성 오류: {}", e))
}

fn render_cover_sheet(wb: &mut Workbook, month: &Value, site: &Value) -> Result<(), String> {
    let ws = wb.add_worksheet();
    ws.set_name("표지").map_err(map_xlsx_err)?;
    ws.set_screen_gridlines(true);
    ws.set_paper_size(9); // A4
    ws.set_portrait();
    ws.set_print_fit_to_pages(1, 1);
    ws.set_print_area(0, 0, 44, 7).map_err(map_xlsx_err)?;
    ws.set_margins(0.5, 0.5, 0.75, 0.75, 0.3, 0.3);

    for col in 0..8u16 {
        ws.set_column_width(col, 9.0).map_err(map_xlsx_err)?;
    }

    let ym = month["ym"].as_str().unwrap_or("");
    let (_, month_num, ym_ko) = format_ym_ko(ym);
    let proj_name = single_line_name(site["name"].as_str().unwrap_or(""));

    let f1 = base_format(28.0)
        .set_bold()
        .set_align(FormatAlign::Center)
        .set_align(FormatAlign::VerticalCenter)
        .set_shrink();
    ws.set_row_height(6, 45.0).map_err(map_xlsx_err)?;
    ws.merge_range(6, 0, 6, 7, &format!("{}월 산업안전관리비 사용내역", month_num), &f1)
        .map_err(map_xlsx_err)?;

    let f2 = base_format(24.0)
        .set_bold()
        .set_align(FormatAlign::Center)
        .set_align(FormatAlign::VerticalCenter)
        .set_shrink();
    ws.set_row_height(25, 40.0).map_err(map_xlsx_err)?;
    ws.merge_range(25, 0, 25, 7, &ym_ko, &f2)
        .map_err(map_xlsx_err)?;

    let p_size = if proj_name.chars().count() > 25 { 20.0 } else { 22.0 };
    let f3 = base_format(p_size)
        .set_bold()
        .set_align(FormatAlign::Center)
        .set_align(FormatAlign::VerticalCenter)
        .set_shrink();
    ws.set_row_height(40, 38.0).map_err(map_xlsx_err)?;
    ws.merge_range(40, 0, 40, 7, &proj_name, &f3)
        .map_err(map_xlsx_err)?;

    Ok(())
}

fn prepare_sig_xlsx_image(
    data_dir: &Path,
    rel_path: &str,
    adj_val: &Value,
) -> Option<(XlsxImage, u32, u32)> {
    if rel_path.trim().is_empty() {
        return None;
    }
    let periodic_dir = super::periodic_dir(data_dir);
    let abs_path = safe_signature_path(&periodic_dir, rel_path)?;
    if !abs_path.is_file() {
        return None;
    }
    let raw = std::fs::read(&abs_path).ok()?;
    let img = image::load_from_memory(&raw).ok()?;
    let (pw, ph) = img.dimensions();
    if pw == 0 || ph == 0 {
        return None;
    }

    let adj = parse_adj(adj_val).unwrap_or_default();
    let base_h = 30.0;
    let mut base_w = base_h * (pw as f64 / ph as f64);
    let factor = if base_w > 100.0 {
        base_w = 100.0;
        (base_w / pw as f64) * adj.scale
    } else {
        (base_h / ph as f64) * adj.scale
    };
    let _ = base_w;

    if is_default_adj(&adj) || adj.rot == 0.0 {
        let w_px = ((pw as f64) * factor).round().max(1.0) as u32;
        let h_px = ((ph as f64) * factor).round().max(1.0) as u32;
        let mut ximg = XlsxImage::new_from_buffer(&raw).ok()?;
        ximg = ximg
            .set_scale_width(w_px as f64 / pw as f64)
            .set_scale_height(h_px as f64 / ph as f64);
        Some((ximg, w_px, h_px))
    } else {
        // 임의 각도 회전 지원 (원본 PIL rotate(-rot, expand=True) 근사)
        let norm = ((-adj.rot % 360.0) + 360.0) % 360.0;
        let rotated = if (norm - 90.0).abs() < 45.0 {
            img.rotate270()
        } else if (norm - 180.0).abs() < 45.0 {
            img.rotate180()
        } else if (norm - 270.0).abs() < 45.0 {
            img.rotate90()
        } else {
            img
        };
        let (rw, rh) = rotated.dimensions();
        let w_px = ((rw as f64) * factor).round().max(1.0) as u32;
        let h_px = ((rh as f64) * factor).round().max(1.0) as u32;
        let mut buf = Vec::new();
        rotated
            .write_to(&mut Cursor::new(&mut buf), ImageFormat::Png)
            .ok()?;
        let mut ximg = XlsxImage::new_from_buffer(&buf).ok()?;
        ximg = ximg
            .set_scale_width(w_px as f64 / rw as f64)
            .set_scale_height(h_px as f64 / rh as f64);
        Some((ximg, w_px, h_px))
    }
}

fn calc_sig_target_center_px(name: &str) -> i32 {
    // 1pt ≈ 1.333px; 46.94pt ≈ 62px; 전각 +4.79pt ≈ +6.4px
    let mut w = 0.0f64;
    for ch in name.trim().chars() {
        if (ch as u32) < 128 {
            w += 0.5;
        } else {
            w += 1.0;
        }
    }
    if w <= 0.0 {
        w = 1.0;
    }
    (62.0 + (w - 3.0) * 6.4).round() as i32
}

fn render_gapji_sheet(
    wb: &mut Workbook,
    data_dir: &Path,
    month: &Value,
    site: &Value,
) -> Result<(), String> {
    let ws = wb.add_worksheet();
    ws.set_name("갑지").map_err(map_xlsx_err)?;
    ws.set_screen_gridlines(true);
    ws.set_paper_size(9);
    ws.set_portrait();
    ws.set_print_fit_to_pages(1, 1);

    let col_widths = [10.0, 19.5, 12.5, 12.0, 13.0, 8.0];
    for (c, w) in col_widths.iter().enumerate() {
        ws.set_column_width(c as u16, *w).map_err(map_xlsx_err)?;
    }

    let ym = month["ym"].as_str().unwrap_or("");
    let (_, _, ym_ko) = format_ym_ko(ym);
    let gapji = &month["gapji"];

    // 1. Title (Row 0)
    ws.set_row_height(0, 35.0).map_err(map_xlsx_err)?;
    let title_fmt = base_format(16.0)
        .set_bold()
        .set_align(FormatAlign::Center)
        .set_align(FormatAlign::VerticalCenter);
    ws.merge_range(0, 0, 0, 5, &format!("{} 산업안전보건관리비 사용내역서", ym_ko), &title_fmt)
        .map_err(map_xlsx_err)?;

    let hdr_fmt = base_format(9.0)
        .set_border(FormatBorder::Thin)
        .set_background_color(COLOR_HEADER_BG)
        .set_align(FormatAlign::Center)
        .set_align(FormatAlign::VerticalCenter)
        .set_text_wrap();
    let val_left_fmt = base_format(9.0)
        .set_border(FormatBorder::Thin)
        .set_align(FormatAlign::Left)
        .set_align(FormatAlign::VerticalCenter);
    let val_center_fmt = base_format(9.0)
        .set_border(FormatBorder::Thin)
        .set_align(FormatAlign::Center)
        .set_align(FormatAlign::VerticalCenter)
        .set_text_wrap();
    let val_krw_fmt = base_format(9.0)
        .set_border(FormatBorder::Thin)
        .set_align(FormatAlign::Right)
        .set_align(FormatAlign::VerticalCenter)
        .set_num_format("\"₩\"#,##0");
    let val_pct_fmt = base_format(9.0)
        .set_border(FormatBorder::Thin)
        .set_align(FormatAlign::Center)
        .set_align(FormatAlign::VerticalCenter)
        .set_num_format("0.00%");

    // 2. Info Table (Rows 1..=4 -> 1-based 2..=5)
    let contract_amt = site["contract_amount"].as_i64().unwrap_or(0) as f64;
    let progress_rate = month["progress_rate"].as_f64().unwrap_or(0.0);

    let info_text = [
        (1u32, "건설업체명", site["company"].as_str().unwrap_or(""), "공    사    명", site["name"].as_str().unwrap_or("")),
        (2u32, "소  재  지", site["address"].as_str().unwrap_or(""), "대    표    자", site["ceo"].as_str().unwrap_or("")),
    ];
    for (r, l1, v1, l2, v2) in info_text {
        ws.set_row_height(r, 22.0).map_err(map_xlsx_err)?;
        ws.write_string_with_format(r, 0, l1, &hdr_fmt).map_err(map_xlsx_err)?;
        ws.write_string_with_format(r, 1, v1, &val_left_fmt).map_err(map_xlsx_err)?;
        ws.write_string_with_format(r, 2, l2, &hdr_fmt).map_err(map_xlsx_err)?;
        ws.merge_range(r, 3, r, 5, v2, &val_center_fmt).map_err(map_xlsx_err)?;
    }

    ws.set_row_height(3, 22.0).map_err(map_xlsx_err)?;
    ws.write_string_with_format(3, 0, "공 사 금 액", &hdr_fmt).map_err(map_xlsx_err)?;
    ws.write_number_with_format(3, 1, contract_amt, &val_krw_fmt).map_err(map_xlsx_err)?;
    ws.write_string_with_format(3, 2, "공  사  기  간", &hdr_fmt).map_err(map_xlsx_err)?;
    ws.merge_range(3, 3, 3, 5, site["period"].as_str().unwrap_or(""), &val_center_fmt)
        .map_err(map_xlsx_err)?;

    ws.set_row_height(4, 22.0).map_err(map_xlsx_err)?;
    ws.write_string_with_format(4, 0, "발  주  자", &hdr_fmt).map_err(map_xlsx_err)?;
    ws.write_string_with_format(4, 1, site["client"].as_str().unwrap_or(""), &val_left_fmt)
        .map_err(map_xlsx_err)?;
    ws.write_string_with_format(4, 2, "누 계 공 정 율", &hdr_fmt).map_err(map_xlsx_err)?;
    ws.merge_range(4, 3, 4, 5, "", &val_pct_fmt).map_err(map_xlsx_err)?;
    ws.write_number_with_format(4, 3, progress_rate, &val_pct_fmt).map_err(map_xlsx_err)?;

    // Rows 5..=7 (1-based 6..=8)
    for r in 5..=7u32 {
        ws.set_row_height(r, 19.0).map_err(map_xlsx_err)?;
    }
    let budget = site["safety_budget"].as_i64().unwrap_or(0) as f64;
    let base_amt = gapji["base_amount"].as_f64().unwrap_or(0.0).round();
    let used_amt = gapji["used"].as_i64().unwrap_or(0) as f64;
    let unused_amt = gapji["unused"].as_i64().unwrap_or(0) as f64;

    ws.merge_range(5, 0, 7, 0, "계  상  된 \n안전관리비", &hdr_fmt).map_err(map_xlsx_err)?;
    ws.merge_range(5, 1, 7, 1, "", &val_krw_fmt).map_err(map_xlsx_err)?;
    ws.write_number_with_format(5, 1, budget, &val_krw_fmt).map_err(map_xlsx_err)?;
    ws.merge_range(5, 2, 7, 2, "공 사 진 척 에 따  른  사  용 기  준  금  액", &hdr_fmt)
        .map_err(map_xlsx_err)?;

    ws.write_string_with_format(5, 3, "사용기준금액:", &hdr_fmt).map_err(map_xlsx_err)?;
    ws.merge_range(5, 4, 5, 5, "", &val_krw_fmt).map_err(map_xlsx_err)?;
    ws.write_number_with_format(5, 4, base_amt, &val_krw_fmt).map_err(map_xlsx_err)?;

    ws.write_string_with_format(6, 3, "실 사용 금액:", &hdr_fmt).map_err(map_xlsx_err)?;
    ws.merge_range(6, 4, 6, 5, "", &val_krw_fmt).map_err(map_xlsx_err)?;
    ws.write_number_with_format(6, 4, used_amt, &val_krw_fmt).map_err(map_xlsx_err)?;

    ws.write_string_with_format(7, 3, "미 사용 금액:", &hdr_fmt).map_err(map_xlsx_err)?;
    ws.merge_range(7, 4, 7, 5, "", &val_krw_fmt).map_err(map_xlsx_err)?;
    ws.write_number_with_format(7, 4, unused_amt, &val_krw_fmt).map_err(map_xlsx_err)?;

    // 3. Item Table (Row 9..=20 -> 1-based 10..=21)
    ws.set_row_height(9, 26.0).map_err(map_xlsx_err)?;
    let tbl_hdr_fmt = base_format(8.5)
        .set_bold()
        .set_border(FormatBorder::Thin)
        .set_background_color(COLOR_HEADER_BG)
        .set_align(FormatAlign::Center)
        .set_align(FormatAlign::VerticalCenter)
        .set_text_wrap();
    ws.merge_range(9, 0, 9, 1, "항        목", &tbl_hdr_fmt).map_err(map_xlsx_err)?;
    ws.write_string_with_format(9, 2, "전월누계\n사용금액", &tbl_hdr_fmt).map_err(map_xlsx_err)?;
    ws.write_string_with_format(9, 3, "당    월 \n사용금액", &tbl_hdr_fmt).map_err(map_xlsx_err)?;
    ws.write_string_with_format(9, 4, "누    계 \n사용금액", &tbl_hdr_fmt).map_err(map_xlsx_err)?;
    ws.write_string_with_format(9, 5, "누계사용\n비율(%)", &tbl_hdr_fmt).map_err(map_xlsx_err)?;

    ws.set_row_height(10, 17.0).map_err(map_xlsx_err)?;
    let bud_fmt = base_format(8.5)
        .set_border(FormatBorder::Thin)
        .set_background_color(COLOR_SUBTOTAL_BG)
        .set_align(FormatAlign::Center)
        .set_align(FormatAlign::VerticalCenter);
    ws.merge_range(10, 0, 10, 1, "예   산   총   액", &bud_fmt).map_err(map_xlsx_err)?;
    for c in 2..=5u16 {
        ws.write_blank(10, c, &bud_fmt).map_err(map_xlsx_err)?;
    }

    let gapji_name_map: HashMap<i64, &str> = GAPJI_CATEGORIES.iter().copied().collect();
    let cat_lbl_fmt = base_format(8.5)
        .set_border(FormatBorder::Thin)
        .set_align(FormatAlign::Left)
        .set_align(FormatAlign::VerticalCenter);
    let num_dash_fmt = base_format(8.5)
        .set_border(FormatBorder::Thin)
        .set_align(FormatAlign::Right)
        .set_align(FormatAlign::VerticalCenter)
        .set_num_format("_(* #,##0_);_(* (#,##0);_(* \"-\"_);_(@_)");
    let num_cur_fmt = base_format(8.5)
        .set_font_color(COLOR_RED_TEXT)
        .set_border(FormatBorder::Thin)
        .set_align(FormatAlign::Right)
        .set_align(FormatAlign::VerticalCenter)
        .set_num_format("_(* #,##0_);_(* (#,##0);_(* \"-\"_);_(@_)");
    let ratio_fmt = base_format(8.5)
        .set_border(FormatBorder::Thin)
        .set_align(FormatAlign::Right)
        .set_align(FormatAlign::VerticalCenter)
        .set_num_format("0.00%");

    let cats = gapji["categories"].as_array().cloned().unwrap_or_default();
    for (idx, cat) in cats.iter().enumerate() {
        let r = 11 + idx as u32;
        ws.set_row_height(r, 16.0).map_err(map_xlsx_err)?;
        let cid = cat["category"].as_i64().unwrap_or(0);
        let cname = gapji_name_map
            .get(&cid)
            .copied()
            .unwrap_or_else(|| cat["name"].as_str().unwrap_or(""));
        ws.merge_range(r, 0, r, 1, &format!(" {}", cname), &cat_lbl_fmt)
            .map_err(map_xlsx_err)?;
        ws.write_number_with_format(r, 2, cat["prev"].as_i64().unwrap_or(0) as f64, &num_dash_fmt)
            .map_err(map_xlsx_err)?;
        ws.write_number_with_format(r, 3, cat["cur"].as_i64().unwrap_or(0) as f64, &num_cur_fmt)
            .map_err(map_xlsx_err)?;
        ws.write_number_with_format(r, 4, cat["cum"].as_i64().unwrap_or(0) as f64, &num_dash_fmt)
            .map_err(map_xlsx_err)?;
        ws.write_number_with_format(r, 5, cat["ratio"].as_f64().unwrap_or(0.0), &ratio_fmt)
            .map_err(map_xlsx_err)?;
    }

    // Total Row (Row 20 -> 1-based 21)
    let tot_r = 20u32;
    ws.set_row_height(tot_r, 18.0).map_err(map_xlsx_err)?;
    let tot_lbl_fmt = base_format(9.0)
        .set_bold()
        .set_border(FormatBorder::Thin)
        .set_background_color(COLOR_HEADER_BG)
        .set_align(FormatAlign::Center)
        .set_align(FormatAlign::VerticalCenter);
    let tot_num_fmt = base_format(9.0)
        .set_bold()
        .set_border(FormatBorder::Thin)
        .set_background_color(COLOR_HEADER_BG)
        .set_align(FormatAlign::Right)
        .set_align(FormatAlign::VerticalCenter)
        .set_num_format("#,##0");
    let tot_cur_fmt = base_format(9.0)
        .set_bold()
        .set_font_color(COLOR_RED_TEXT)
        .set_border(FormatBorder::Thin)
        .set_background_color(COLOR_HEADER_BG)
        .set_align(FormatAlign::Right)
        .set_align(FormatAlign::VerticalCenter)
        .set_num_format("#,##0");
    let tot_pct_fmt = base_format(9.0)
        .set_bold()
        .set_border(FormatBorder::Thin)
        .set_background_color(COLOR_HEADER_BG)
        .set_align(FormatAlign::Right)
        .set_align(FormatAlign::VerticalCenter)
        .set_num_format("0.00%");

    let tot = &gapji["total"];
    ws.merge_range(tot_r, 0, tot_r, 1, "합       계", &tot_lbl_fmt).map_err(map_xlsx_err)?;
    ws.write_number_with_format(tot_r, 2, tot["prev"].as_i64().unwrap_or(0) as f64, &tot_num_fmt)
        .map_err(map_xlsx_err)?;
    ws.write_number_with_format(tot_r, 3, tot["cur"].as_i64().unwrap_or(0) as f64, &tot_cur_fmt)
        .map_err(map_xlsx_err)?;
    ws.write_number_with_format(tot_r, 4, tot["cum"].as_i64().unwrap_or(0) as f64, &tot_num_fmt)
        .map_err(map_xlsx_err)?;
    ws.write_number_with_format(tot_r, 5, tot["ratio"].as_f64().unwrap_or(0.0), &tot_pct_fmt)
        .map_err(map_xlsx_err)?;

    // 4. Confirmation Text (Rows 22, 23, 24..25 -> 1-based 23, 24, 25..26)
    ws.set_row_height(22, 28.0).map_err(map_xlsx_err)?;
    let conf_fmt = base_format(9.0)
        .set_align(FormatAlign::Center)
        .set_align(FormatAlign::VerticalCenter)
        .set_text_wrap();
    ws.merge_range(
        22,
        0,
        22,
        5,
        " 건설업 산업안전보건관리비 계상 및 사용기준 제10조 제1항의 규정에 의하여\n 위와 같이 사용내역서를 작성하였습니다.",
        &conf_fmt,
    )
    .map_err(map_xlsx_err)?;

    ws.set_row_height(23, 24.0).map_err(map_xlsx_err)?;
    let wdate_fmt = base_format(9.5)
        .set_align(FormatAlign::Center)
        .set_align(FormatAlign::VerticalCenter);
    let wdate_str = format_written_date_ko(month["written_date"].as_str().unwrap_or(""), ym);
    ws.merge_range(23, 0, 23, 5, &wdate_str, &wdate_fmt)
        .map_err(map_xlsx_err)?;

    ws.set_row_height(24, 40.0).map_err(map_xlsx_err)?;
    let safe_mgr = {
        let s = site["safety_manager"].as_str().unwrap_or("").trim();
        if s.is_empty() { " " } else { s }
    };
    let site_mgr = {
        let s = site["site_manager"].as_str().unwrap_or("").trim();
        if s.is_empty() { " " } else { s }
    };
    let sig_fmt = base_format(9.5)
        .set_align(FormatAlign::Center)
        .set_align(FormatAlign::VerticalCenter)
        .set_text_wrap();
    ws.merge_range(
        24,
        0,
        25,
        5,
        &format!(
            "           안전관리자   {} (서 명 또는 인)          \n\n           현장소장     {} (서 명 또는 인)",
            safe_mgr, site_mgr
        ),
        &sig_fmt,
    )
    .map_err(map_xlsx_err)?;

    // 5. Signature Image Overlay
    let show_sig = month["show_signature"].as_i64().unwrap_or(1) != 0;
    if show_sig {
        let insert_sig = |ws: &mut Worksheet,
                          rel_path: &str,
                          adj_val: &Value,
                          mgr_name: &str,
                          base_cy_px: i32| {
            if let Some((ximg, w_px, h_px)) = prepare_sig_xlsx_image(data_dir, rel_path, adj_val) {
                let adj = parse_adj(adj_val).unwrap_or_default();
                let cx = calc_sig_target_center_px(mgr_name) + (adj.dx * 1.333).round() as i32;
                let cy = base_cy_px + (adj.dy * 1.333).round() as i32;
                let x_off = (cx - (w_px as i32) / 2).max(0) as u32;
                let y_off = (cy - (h_px as i32) / 2).max(0) as u32;
                let _ = ws.insert_image_with_offset(24, 3, &ximg, x_off, y_off);
            }
        };
        insert_sig(
            ws,
            site["sig_safety"].as_str().unwrap_or(""),
            &site["sig_safety_adj"],
            safe_mgr,
            23,
        );
        insert_sig(
            ws,
            site["sig_site"].as_str().unwrap_or(""),
            &site["sig_site_adj"],
            site_mgr,
            54,
        );
    }

    Ok(())
}

fn render_eulji_sheet(wb: &mut Workbook, month: &Value) -> Result<(), String> {
    let ws = wb.add_worksheet();
    ws.set_name("을지").map_err(map_xlsx_err)?;
    ws.set_screen_gridlines(true);
    ws.set_paper_size(9);
    ws.set_portrait();
    ws.set_print_fit_to_pages(1, 0);
    ws.set_repeat_rows(1, 1).map_err(map_xlsx_err)?;

    let col_widths = [24.0, 11.0, 22.0, 7.0, 11.0, 12.0];
    for (c, w) in col_widths.iter().enumerate() {
        ws.set_column_width(c as u16, *w).map_err(map_xlsx_err)?;
    }

    let ym = month["ym"].as_str().unwrap_or("");
    let (_, _, ym_ko) = format_ym_ko(ym);

    ws.set_row_height(0, 30.0).map_err(map_xlsx_err)?;
    let title_fmt = base_format(16.0)
        .set_bold()
        .set_align(FormatAlign::Center)
        .set_align(FormatAlign::VerticalCenter);
    ws.merge_range(0, 0, 0, 5, &format!("{} 항목별 사용내역", ym_ko), &title_fmt)
        .map_err(map_xlsx_err)?;

    ws.set_row_height(1, 22.0).map_err(map_xlsx_err)?;
    let hdr_fmt = base_format(9.0)
        .set_bold()
        .set_border(FormatBorder::Thin)
        .set_background_color(COLOR_HEADER_BG)
        .set_align(FormatAlign::Center)
        .set_align(FormatAlign::VerticalCenter);
    let headers = ["항        목", "사용일자", "사  용  내  역", "수 량", "단 가", "금   액"];
    for (c, h) in headers.iter().enumerate() {
        ws.write_string_with_format(1, c as u16, *h, &hdr_fmt)
            .map_err(map_xlsx_err)?;
    }

    let mut by_cat: HashMap<i64, Vec<&Value>> = HashMap::new();
    for c in 1..=9 {
        by_cat.insert(c, Vec::new());
    }
    if let Some(items) = month["items"].as_array() {
        for it in items {
            let cid = it["category"].as_i64().unwrap_or(0);
            if let Some(list) = by_cat.get_mut(&cid) {
                list.push(it);
            }
        }
    }

    let cat_fmt = base_format(8.5)
        .set_border(FormatBorder::Thin)
        .set_align(FormatAlign::Left)
        .set_align(FormatAlign::VerticalCenter)
        .set_text_wrap();
    let center_fmt = base_format(8.5)
        .set_border(FormatBorder::Thin)
        .set_align(FormatAlign::Center)
        .set_align(FormatAlign::VerticalCenter);
    let desc_fmt = base_format(8.5)
        .set_border(FormatBorder::Thin)
        .set_align(FormatAlign::Left)
        .set_align(FormatAlign::VerticalCenter);
    let qty_int_fmt = base_format(8.5)
        .set_border(FormatBorder::Thin)
        .set_align(FormatAlign::Center)
        .set_align(FormatAlign::VerticalCenter)
        .set_num_format("#,##0");
    let qty_dec_fmt = base_format(8.5)
        .set_border(FormatBorder::Thin)
        .set_align(FormatAlign::Center)
        .set_align(FormatAlign::VerticalCenter)
        .set_num_format("#,##0.##");
    let qty_frac_fmt = base_format(8.5)
        .set_border(FormatBorder::Thin)
        .set_align(FormatAlign::Center)
        .set_align(FormatAlign::VerticalCenter)
        .set_num_format("# ?/?");
    let num_right_fmt = base_format(8.5)
        .set_border(FormatBorder::Thin)
        .set_align(FormatAlign::Right)
        .set_align(FormatAlign::VerticalCenter)
        .set_num_format("#,##0");
    let sub_blank_fmt = base_format(8.5)
        .set_border(FormatBorder::Thin)
        .set_background_color(COLOR_SUBTOTAL_BG);
    let sub_right_fmt = base_format(8.5)
        .set_border(FormatBorder::Thin)
        .set_background_color(COLOR_SUBTOTAL_BG)
        .set_align(FormatAlign::Right)
        .set_align(FormatAlign::VerticalCenter);

    let eulji_map: HashMap<i64, &str> = EULJI_CATEGORIES.iter().copied().collect();
    let mut curr_row = 2u32;
    let mut total_amount: i64 = 0;

    for cat_id in 1..=9i64 {
        let cat_name = eulji_map.get(&cat_id).copied().unwrap_or("");
        let cat_items = &by_cat[&cat_id];
        let cat_row_h = if cat_name.chars().count() > 16 { 28.0 } else { 18.0 };

        if cat_items.is_empty() {
            ws.set_row_height(curr_row, cat_row_h).map_err(map_xlsx_err)?;
            ws.write_string_with_format(curr_row, 0, cat_name, &cat_fmt)
                .map_err(map_xlsx_err)?;
            for c in 1..=4u16 {
                ws.write_string_with_format(curr_row, c, "", &center_fmt)
                    .map_err(map_xlsx_err)?;
            }
            ws.write_string_with_format(curr_row, 5, "-", &center_fmt)
                .map_err(map_xlsx_err)?;
            curr_row += 1;

            ws.set_row_height(curr_row, 16.0).map_err(map_xlsx_err)?;
            ws.write_string_with_format(curr_row, 0, "", &sub_blank_fmt)
                .map_err(map_xlsx_err)?;
            ws.merge_range(curr_row, 1, curr_row, 5, "₩0", &sub_right_fmt)
                .map_err(map_xlsx_err)?;
            curr_row += 1;
        } else {
            let mut subtotal: i64 = 0;
            for (idx, it) in cat_items.iter().enumerate() {
                let rh = if idx == 0 { cat_row_h } else { 16.0 };
                ws.set_row_height(curr_row, rh).map_err(map_xlsx_err)?;
                ws.write_string_with_format(curr_row, 0, if idx == 0 { cat_name } else { "" }, &cat_fmt)
                    .map_err(map_xlsx_err)?;

                let d_str = format_item_date_ko(it["used_date"].as_str().unwrap_or(""));
                let desc = it["description"].as_str().unwrap_or("");
                let qty = it["qty"].as_f64().unwrap_or(1.0);
                let unit_p = it["unit_price"].as_i64().unwrap_or(0) as f64;
                let amt = it["amount"].as_i64().unwrap_or(0);
                subtotal = subtotal.saturating_add(amt);

                ws.write_string_with_format(curr_row, 1, &d_str, &center_fmt)
                    .map_err(map_xlsx_err)?;
                ws.write_string_with_format(curr_row, 2, desc, &desc_fmt)
                    .map_err(map_xlsx_err)?;
                let is_common_frac = |q: f64| -> bool {
                    if q <= 0.0 || (q - q.round()).abs() < 1e-6 {
                        return false;
                    }
                    let frac = q - q.floor();
                    for d in 2..=12 {
                        let n = (frac * d as f64).round();
                        if n >= 1.0 && n < d as f64 && (frac - n / d as f64).abs() <= 1e-6 {
                            return true;
                        }
                    }
                    false
                };
                let qf = if (qty - qty.trunc()).abs() < 1e-9 {
                    &qty_int_fmt
                } else if is_common_frac(qty) {
                    &qty_frac_fmt
                } else {
                    &qty_dec_fmt
                };
                ws.write_number_with_format(curr_row, 3, qty, qf).map_err(map_xlsx_err)?;
                ws.write_number_with_format(curr_row, 4, unit_p, &num_right_fmt)
                    .map_err(map_xlsx_err)?;
                ws.write_number_with_format(curr_row, 5, amt as f64, &num_right_fmt)
                    .map_err(map_xlsx_err)?;
                curr_row += 1;
            }
            total_amount = total_amount.saturating_add(subtotal);

            ws.set_row_height(curr_row, 16.0).map_err(map_xlsx_err)?;
            ws.write_string_with_format(curr_row, 0, "", &sub_blank_fmt)
                .map_err(map_xlsx_err)?;
            ws.merge_range(curr_row, 1, curr_row, 5, &format_krw_str(subtotal), &sub_right_fmt)
                .map_err(map_xlsx_err)?;
            curr_row += 1;
        }
    }

    ws.set_row_height(curr_row, 18.0).map_err(map_xlsx_err)?;
    let tot_lbl_fmt = base_format(9.0)
        .set_bold()
        .set_border(FormatBorder::Thin)
        .set_background_color(COLOR_TOTAL_BG)
        .set_align(FormatAlign::Center)
        .set_align(FormatAlign::VerticalCenter);
    let tot_val_fmt = base_format(9.0)
        .set_bold()
        .set_border(FormatBorder::Thin)
        .set_background_color(COLOR_TOTAL_BG)
        .set_align(FormatAlign::Right)
        .set_align(FormatAlign::VerticalCenter);
    ws.write_string_with_format(curr_row, 0, "총  합  계", &tot_lbl_fmt)
        .map_err(map_xlsx_err)?;
    ws.merge_range(curr_row, 1, curr_row, 5, &format_krw_str(total_amount), &tot_val_fmt)
        .map_err(map_xlsx_err)?;

    Ok(())
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum CropMode {
    Cover,
    Fit,
}

#[derive(Clone, Debug)]
struct FieldSpec {
    key: &'static str,
    label: &'static str,
}

#[derive(Clone, Debug)]
struct PhotoboardItem {
    file_path: String,
    rotation: i64,
    crop_mode: CropMode,
    location: String,
    date_str: String,
    content: String,
    custom1: String,
    custom2: String,
}

impl PhotoboardItem {
    fn field_value(&self, key: &str) -> &str {
        match key {
            "location" => &self.location,
            "date_str" => &self.date_str,
            "content" => &self.content,
            "custom1" => &self.custom1,
            "custom2" => &self.custom2,
            _ => "",
        }
    }
}

#[derive(Clone, Debug)]
struct EvidenceGroup {
    name: String,
    per_page: i64,
    fit_mode: String,
    date_mode: String,
    photos: Vec<Value>,
}

fn format_evidence_amount_str(val: &Value) -> String {
    if let Some(n) = val.as_i64() {
        return format_krw_str(n);
    }
    if let Some(f) = val.as_f64() {
        if f.is_finite() {
            return format_krw_str(f.round() as i64);
        }
    }
    String::new()
}

fn build_photoboard_items(
    photo_rows: &[Value],
    kind: &str,
    fit_mode: &str,
    date_mode: &str,
    item_dates: Option<&HashMap<i64, String>>,
    ev_dates: Option<&HashMap<i64, String>>,
) -> (Vec<PhotoboardItem>, Vec<FieldSpec>) {
    let mut items = Vec::with_capacity(photo_rows.len());
    if kind == "site" {
        for r in photo_rows {
            items.push(PhotoboardItem {
                file_path: r["file_path"].as_str().unwrap_or("").to_string(),
                rotation: r["rotation"].as_i64().unwrap_or(0),
                crop_mode: CropMode::Cover,
                location: r["location"].as_str().unwrap_or("").to_string(),
                date_str: effective_photo_date(r, date_mode, item_dates, ev_dates),
                content: r["content"].as_str().unwrap_or("").to_string(),
                custom1: String::new(),
                custom2: String::new(),
            });
        }
        let fields = vec![
            FieldSpec { key: "location", label: "위    치" },
            FieldSpec { key: "date_str", label: "촬 영 일 자" },
            FieldSpec { key: "content", label: "내       용" },
        ];
        (items, fields)
    } else {
        let crop_mode = if fit_mode == "fit" { CropMode::Fit } else { CropMode::Cover };
        for r in photo_rows {
            items.push(PhotoboardItem {
                file_path: r["file_path"].as_str().unwrap_or("").to_string(),
                rotation: r["rotation"].as_i64().unwrap_or(0),
                crop_mode,
                location: String::new(),
                date_str: String::new(),
                content: r["content"].as_str().unwrap_or("").to_string(),
                custom1: effective_photo_date(r, date_mode, item_dates, None),
                custom2: format_evidence_amount_str(&r["amount"]),
            });
        }
        let fields = vec![
            FieldSpec { key: "custom1", label: "거 래 일 자" },
            FieldSpec { key: "custom2", label: "금    액" },
            FieldSpec { key: "content", label: "내       용" },
        ];
        (items, fields)
    }
}

fn group_evidence_boards(month: &Value, ev_photos: &[Value]) -> Vec<EvidenceGroup> {
    let boards = month["evidence_boards"].as_array().cloned().unwrap_or_default();
    let valid_ids: HashSet<i64> = boards.iter().filter_map(|b| b["id"].as_i64()).collect();

    let mut groups = Vec::new();
    let basic_photos: Vec<Value> = ev_photos
        .iter()
        .filter(|p| {
            p["board_id"]
                .as_i64()
                .map(|bid| !valid_ids.contains(&bid))
                .unwrap_or(true)
        })
        .cloned()
        .collect();
    if !basic_photos.is_empty() {
        let per_page = if month["evidence_per_page"].as_i64() == Some(1) { 1 } else { 2 };
        let fit_mode = if month["evidence_fit"].as_str() == Some("cover") {
            "cover".to_string()
        } else {
            "fit".to_string()
        };
        let date_mode = month["evidence_date_mode"]
            .as_str()
            .filter(|s| !s.is_empty())
            .unwrap_or("receipt")
            .to_string();
        groups.push(EvidenceGroup {
            name: String::new(),
            per_page,
            fit_mode,
            date_mode,
            photos: basic_photos,
        });
    }

    for b in boards {
        let bid = match b["id"].as_i64() {
            Some(id) => id,
            None => continue,
        };
        let b_photos: Vec<Value> = ev_photos
            .iter()
            .filter(|p| p["board_id"].as_i64() == Some(bid))
            .cloned()
            .collect();
        if b_photos.is_empty() {
            continue;
        }
        let per_page = if b["per_page"].as_i64() == Some(1) { 1 } else { 2 };
        let fit_mode = if b["fit_mode"].as_str() == Some("cover") {
            "cover".to_string()
        } else {
            "fit".to_string()
        };
        let date_mode = b["date_mode"]
            .as_str()
            .filter(|s| !s.is_empty())
            .unwrap_or("receipt")
            .to_string();
        groups.push(EvidenceGroup {
            name: b["name"].as_str().unwrap_or("").to_string(),
            per_page,
            fit_mode,
            date_mode,
            photos: b_photos,
        });
    }
    groups
}

fn sanitize_sheet_name(raw_board_name: &str, used: &mut HashSet<String>) -> String {
    let raw = if raw_board_name.trim().is_empty() {
        "증빙".to_string()
    } else {
        format!("증빙_{}", raw_board_name)
    };
    let cleaned: String = raw
        .chars()
        .filter(|c| !matches!(c, '[' | ']' | ':' | '*' | '?' | '/' | '\\'))
        .take(31)
        .collect();
    let base = if cleaned.is_empty() {
        "증빙".to_string()
    } else {
        cleaned
    };
    let mut candidate = base.clone();
    let mut counter = 2usize;
    while used.contains(&candidate) {
        let suffix = format!("({})", counter);
        let max_prefix = 31usize.saturating_sub(suffix.chars().count());
        let prefix: String = base.chars().take(max_prefix).collect();
        candidate = format!("{}{}", prefix, suffix);
        counter += 1;
    }
    used.insert(candidate.clone());
    candidate
}

fn process_photoboard_image(
    data_dir: &Path,
    item: &PhotoboardItem,
    target_w: u32,
    target_h: u32,
) -> Option<Vec<u8>> {
    if item.file_path.is_empty() {
        return None;
    }
    let periodic_dir = super::periodic_dir(data_dir);
    let abs_path = safe_photo_delete_path(&periodic_dir, &item.file_path)?;
    if !abs_path.is_file() {
        return None;
    }
    let bytes = std::fs::read(&abs_path).ok()?;
    let exif_meta = extract_exif_meta(&bytes);
    let mut img = check_dimensions_and_decode(&bytes).ok()?;
    img = apply_exif_orientation(img, exif_meta.orientation);
    img = apply_clockwise_rotation(img, item.rotation);

    let (orig_w, orig_h) = img.dimensions();
    if orig_w == 0 || orig_h == 0 || target_w == 0 || target_h == 0 {
        return None;
    }

    let final_img: DynamicImage = match item.crop_mode {
        CropMode::Fit => {
            let scale = (target_w as f64 / orig_w as f64).min(target_h as f64 / orig_h as f64);
            let nw = ((orig_w as f64 * scale) as u32).max(1).min(target_w);
            let nh = ((orig_h as f64 * scale) as u32).max(1).min(target_h);
            let resized = img.resize_exact(nw, nh, FilterType::Lanczos3).into_rgb8();
            let mut canvas = RgbImage::from_pixel(target_w, target_h, image::Rgb([255, 255, 255]));
            let ox = ((target_w - nw) / 2) as i64;
            let oy = ((target_h - nh) / 2) as i64;
            image::imageops::overlay(&mut canvas, &resized, ox, oy);
            DynamicImage::ImageRgb8(canvas)
        }
        CropMode::Cover => {
            let scale = (target_w as f64 / orig_w as f64).max(target_h as f64 / orig_h as f64);
            let nw = ((orig_w as f64 * scale) as u32).max(target_w);
            let nh = ((orig_h as f64 * scale) as u32).max(target_h);
            let resized = img.resize_exact(nw, nh, FilterType::Lanczos3);
            let left = (nw - target_w) / 2;
            let top = (nh - target_h) / 2;
            resized.crop_imm(left, top, target_w, target_h)
        }
    };

    let rgb = final_img.into_rgb8();
    let mut out = Vec::new();
    let mut enc = JpegEncoder::new_with_quality(&mut out, 92);
    enc.encode_image(&rgb).ok()?;
    Some(out)
}

fn pb_table_format(bold: bool, left_med: bool, right_med: bool, bottom_med: bool) -> Format {
    let mut fmt = base_format(11.0)
        .set_align(FormatAlign::Center)
        .set_align(FormatAlign::VerticalCenter)
        .set_border_top(FormatBorder::Thin)
        .set_border_bottom(if bottom_med {
            FormatBorder::Medium
        } else {
            FormatBorder::Thin
        })
        .set_border_left(if left_med {
            FormatBorder::Medium
        } else {
            FormatBorder::Thin
        })
        .set_border_right(if right_med {
            FormatBorder::Medium
        } else {
            FormatBorder::Thin
        });
    if bold {
        fmt = fmt.set_bold();
    }
    fmt
}

fn write_pb_cell_or_merge(
    ws: &mut Worksheet,
    row: u32,
    c1: u16,
    c2: u16,
    text: &str,
    fmt: &Format,
) -> Result<(), String> {
    if c1 == c2 {
        ws.write_string_with_format(row, c1, text, fmt)
            .map_err(map_xlsx_err)?;
    } else {
        ws.merge_range(row, c1, row, c2, text, fmt)
            .map_err(map_xlsx_err)?;
    }
    Ok(())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct PhotoboardBox {
    box_w: u32,
    box_h: u32,
    target_img_w: u32,
    target_img_h: u32,
    col_off_px: u32,
    row_off_px: u32,
}

const PHOTOBOARD_COL_WIDTHS: [f64; 9] = [5.63, 8.38, 10.63, 12.38, 10.63, 5.88, 10.13, 9.88, 8.25];
const PHOTOBOARD_MARGIN_PX: u32 = 8;
const PHOTOBOARD_EXTRA_MARGIN_X_MIN: u32 = 18;
const PHOTOBOARD_EXTRA_MARGIN_Y_MIN: u32 = 6;

fn col_width_to_px(w: f64) -> u32 {
    if !w.is_finite() || w <= 0.0 {
        return 0;
    }
    (w * 7.0 + 5.0).floor().max(1.0) as u32
}

fn row_pt_to_px(pt: f64) -> u32 {
    if !pt.is_finite() || pt <= 0.0 {
        return 0;
    }
    (pt * 96.0 / 72.0).floor().max(1.0) as u32
}

fn photoboard_slot_row_heights(per_page: i64, row_count: usize) -> Vec<f64> {
    if per_page == 1 {
        if row_count <= 1 {
            let mut v = vec![34.5];
            v.extend(std::iter::repeat_n(75.0, 8));
            v.push(37.5);
            v
        } else {
            let mut v = vec![34.5];
            v.extend(std::iter::repeat_n(82.5, 7));
            v.push(37.5);
            v
        }
    } else if row_count <= 1 {
        let mut v = vec![17.25];
        v.extend(std::iter::repeat_n(38.25, 7));
        v.push(17.25);
        v.push(22.5);
        v
    } else {
        let mut v = vec![17.25];
        v.extend(std::iter::repeat_n(38.25, 7));
        v.push(17.25);
        v
    }
}

fn compute_photoboard_box(col_widths: &[f64], row_heights_pt: &[f64], margin_px: u32) -> PhotoboardBox {
    let box_w: u32 = col_widths.iter().map(|w| col_width_to_px(*w)).sum();
    let box_h: u32 = row_heights_pt.iter().map(|pt| row_pt_to_px(*pt)).sum();
    // Excel(Windows/Calibri·맑은고딕) 열 폭 반올림/패딩 차이를 흡수하기 위한 안전 여유(상자 폭의 3%, 최소 18px)
    let extra_x = ((box_w * 3) / 100).max(PHOTOBOARD_EXTRA_MARGIN_X_MIN);
    let extra_y = ((box_h * 2) / 100).max(PHOTOBOARD_EXTRA_MARGIN_Y_MIN);
    let safe_margin_x = margin_px.saturating_add(extra_x);
    let safe_margin_y = margin_px.saturating_add(extra_y);
    let target_img_w = box_w.saturating_sub(safe_margin_x.saturating_mul(2)).max(1);
    let target_img_h = box_h.saturating_sub(safe_margin_y.saturating_mul(2)).max(1);
    let col_off_px = box_w.saturating_sub(target_img_w) / 2;
    let row_off_px = box_h.saturating_sub(target_img_h) / 2;
    PhotoboardBox {
        box_w,
        box_h,
        target_img_w,
        target_img_h,
        col_off_px,
        row_off_px,
    }
}

fn fit_print_scale(box_w_px: u32, base_scale: u16, left_margin_in: f64, right_margin_in: f64) -> u16 {
    let a4_width_in = 8.2677;
    let printable_px = ((a4_width_in - left_margin_in - right_margin_in) * 96.0).max(1.0);
    let scaled_w = (box_w_px as f64) * (base_scale as f64) / 100.0;
    if scaled_w <= printable_px {
        base_scale
    } else {
        let max_scale = ((printable_px / (box_w_px.max(1) as f64)) * 100.0).floor() as u16;
        max_scale.clamp(10, base_scale)
    }
}

fn write_photoboard_sheet(
    wb: &mut Workbook,
    data_dir: &Path,
    sheet_name: &str,
    items: &[PhotoboardItem],
    project_name: &str,
    subtitle: &str,
    fields: &[FieldSpec],
    per_page: i64,
) -> Result<(), String> {
    if items.is_empty() {
        return Ok(());
    }
    let proj_name = if project_name.trim().is_empty() {
        "공사명 미지정"
    } else {
        project_name
    };

    let ws = wb.add_worksheet();
    ws.set_name(sheet_name).map_err(map_xlsx_err)?;
    ws.set_paper_size(9);
    ws.set_portrait();
    ws.set_repeat_rows(0, 1).map_err(map_xlsx_err)?;
    ws.set_margins(0.63, 0.55, 0.748, 0.748, 0.3, 0.3);

    for (idx, w) in PHOTOBOARD_COL_WIDTHS.iter().enumerate() {
        ws.set_column_width(idx as u16, *w).map_err(map_xlsx_err)?;
    }

    let title_fmt = base_format(24.0)
        .set_bold()
        .set_align(FormatAlign::Center)
        .set_align(FormatAlign::VerticalCenter);
    ws.set_row_height(0, 33.75).map_err(map_xlsx_err)?;
    ws.merge_range(0, 0, 0, 8, "사  진  대  지", &title_fmt)
        .map_err(map_xlsx_err)?;

    let proj_fmt = base_format(11.0)
        .set_align(FormatAlign::Left)
        .set_align(FormatAlign::VerticalCenter);
    let sub_fmt = base_format(11.0)
        .set_align(FormatAlign::Right)
        .set_align(FormatAlign::VerticalCenter);
    ws.set_row_height(1, 22.5).map_err(map_xlsx_err)?;
    ws.write_string_with_format(1, 0, &format!("공사명 : {}", proj_name), &proj_fmt)
        .map_err(map_xlsx_err)?;
    if !subtitle.trim().is_empty() {
        ws.merge_range(1, 6, 1, 8, &format!("구분 : {}", subtitle), &sub_fmt)
            .map_err(map_xlsx_err)?;
    }

    let total_slots = if per_page == 1 {
        items.len()
    } else if items.len() % 2 != 0 {
        items.len() + 1
    } else {
        items.len()
    };

    let active_fields: Vec<FieldSpec> = if fields.is_empty() {
        vec![
            FieldSpec { key: "location", label: "위    치" },
            FieldSpec { key: "date_str", label: "촬 영 일 자" },
            FieldSpec { key: "content", label: "내       용" },
        ]
    } else {
        fields.to_vec()
    };
    let row_count = if active_fields.len() <= 2 { 1 } else { 2 };

    let mut page_breaks: Vec<u32> = Vec::new();
    let slot_heights = photoboard_slot_row_heights(per_page, row_count);
    let pb_box = compute_photoboard_box(&PHOTOBOARD_COL_WIDTHS, &slot_heights, PHOTOBOARD_MARGIN_PX);
    let print_scale = fit_print_scale(pb_box.box_w, 96, 0.63, 0.55);
    ws.set_print_scale(print_scale);

    for idx in 0..total_slots {
        let item = items.get(idx);
        let start_row: u32 = 2 + (idx as u32) * 11;

        for (offset, h_pt) in slot_heights.iter().enumerate() {
            ws.set_row_height(start_row + offset as u32, *h_pt)
                .map_err(map_xlsx_err)?;
        }
        let photo_end_row = start_row + (slot_heights.len() as u32) - 1;

        for r in start_row..=photo_end_row {
            for c in 0u16..9 {
                let mut fmt = Format::new();
                if r == start_row {
                    fmt = fmt.set_border_top(FormatBorder::Medium);
                }
                if r == photo_end_row {
                    fmt = fmt.set_border_bottom(FormatBorder::Thin);
                }
                if c == 0 {
                    fmt = fmt.set_border_left(FormatBorder::Medium);
                }
                if c == 8 {
                    fmt = fmt.set_border_right(FormatBorder::Medium);
                }
                ws.write_blank(r, c, &fmt).map_err(map_xlsx_err)?;
            }
        }

        if let Some(it) = item {
            if let Some(jpeg_bytes) =
                process_photoboard_image(data_dir, it, pb_box.target_img_w, pb_box.target_img_h)
            {
                let xlsx_img = XlsxImage::new_from_buffer(&jpeg_bytes).map_err(map_xlsx_err)?;
                ws.insert_image_with_offset(
                    start_row,
                    0,
                    &xlsx_img,
                    pb_box.col_off_px,
                    pb_box.row_off_px,
                )
                .map_err(map_xlsx_err)?;
            }
        }

        let val_of = |key: &str| -> &str { item.map(|it| it.field_value(key)).unwrap_or("") };

        if row_count == 1 {
            let t_row = start_row + 10;
            ws.set_row_height(t_row, 22.5).map_err(map_xlsx_err)?;
            if active_fields.len() == 1 {
                let f = &active_fields[0];
                write_pb_cell_or_merge(ws, t_row, 0, 1, f.label, &pb_table_format(true, true, false, true))?;
                write_pb_cell_or_merge(ws, t_row, 2, 8, val_of(f.key), &pb_table_format(false, false, true, true))?;
            } else {
                let f1 = &active_fields[0];
                let f2 = &active_fields[1];
                write_pb_cell_or_merge(ws, t_row, 0, 1, f1.label, &pb_table_format(true, true, false, true))?;
                write_pb_cell_or_merge(ws, t_row, 2, 3, val_of(f1.key), &pb_table_format(false, false, false, true))?;
                write_pb_cell_or_merge(ws, t_row, 4, 5, f2.label, &pb_table_format(true, false, false, true))?;
                write_pb_cell_or_merge(ws, t_row, 6, 8, val_of(f2.key), &pb_table_format(false, false, true, true))?;
            }
        } else {
            let t_row1 = start_row + 9;
            let t_row2 = start_row + 10;
            ws.set_row_height(t_row1, 22.5).map_err(map_xlsx_err)?;
            ws.set_row_height(t_row2, 22.5).map_err(map_xlsx_err)?;

            let f1 = &active_fields[0];
            let f2 = &active_fields[1];
            write_pb_cell_or_merge(ws, t_row1, 0, 1, f1.label, &pb_table_format(true, true, false, false))?;
            write_pb_cell_or_merge(ws, t_row1, 2, 3, val_of(f1.key), &pb_table_format(false, false, false, false))?;
            write_pb_cell_or_merge(ws, t_row1, 4, 5, f2.label, &pb_table_format(true, false, false, false))?;
            write_pb_cell_or_merge(ws, t_row1, 6, 8, val_of(f2.key), &pb_table_format(false, false, true, false))?;

            if active_fields.len() == 3 {
                let f3 = &active_fields[2];
                write_pb_cell_or_merge(ws, t_row2, 0, 1, f3.label, &pb_table_format(true, true, false, true))?;
                write_pb_cell_or_merge(ws, t_row2, 2, 8, val_of(f3.key), &pb_table_format(false, false, true, true))?;
            } else {
                let f3 = &active_fields[2];
                let f4 = &active_fields[3];
                write_pb_cell_or_merge(ws, t_row2, 0, 1, f3.label, &pb_table_format(true, true, false, true))?;
                write_pb_cell_or_merge(ws, t_row2, 2, 3, val_of(f3.key), &pb_table_format(false, false, false, true))?;
                write_pb_cell_or_merge(ws, t_row2, 4, 5, f4.label, &pb_table_format(true, false, false, true))?;
                write_pb_cell_or_merge(ws, t_row2, 6, 8, val_of(f4.key), &pb_table_format(false, false, true, true))?;
            }
        }

        if per_page == 1 {
            if idx + 1 < total_slots {
                page_breaks.push(start_row + 11);
            }
        } else if (idx + 1) % 2 == 0 && idx + 1 < total_slots {
            page_breaks.push(start_row + 11);
        }
    }

    if !page_breaks.is_empty() {
        ws.set_page_breaks(&page_breaks).map_err(map_xlsx_err)?;
    }

    Ok(())
}

pub fn export_month_xlsx(
    data_dir: &Path,
    month_id: i64,
    parts: &[String],
) -> Result<(String, Vec<u8>), String> {
    if !super::db_path(data_dir).is_file() {
        return Err(api_err(404, "월을 찾을 수 없습니다."));
    }

    let wanted: Vec<&str> = ["cover", "gapji", "eulji", "photos", "evidence"]
        .iter()
        .copied()
        .filter(|p| parts.iter().any(|x| x == p))
        .collect();
    if wanted.is_empty() {
        return Err(api_err(400, "내보낼 시트를 1개 이상 선택하세요."));
    }

    let month = get_month(data_dir, month_id)?;
    let site_id = month["site_id"]
        .as_i64()
        .ok_or_else(|| api_err(404, "현장을 찾을 수 없습니다."))?;
    let site = get_site(data_dir, site_id)?;

    let default_filename = build_export_filename_ext(
        site["name"].as_str().unwrap_or(""),
        month["ym"].as_str().unwrap_or(""),
        "xlsx",
    );

    let proj_name = single_line_name(site["name"].as_str().unwrap_or(""));
    let all_photos = month["photos"].as_array().cloned().unwrap_or_default();
    let current_items = month["items"].as_array().cloned().unwrap_or_default();
    let mut site_photos = Vec::new();
    let mut ev_photos = Vec::new();
    for p in all_photos {
        if p["kind"].as_str() == Some("site") {
            site_photos.push(p);
        } else if p["kind"].as_str() == Some("evidence") {
            ev_photos.push(p);
        }
    }
    let (item_dates, ev_dates) = build_date_maps(&current_items, &ev_photos);
    let site_date_mode = month["site_date_mode"].as_str().unwrap_or("user");

    let mut wb = Workbook::new();
    let mut used_sheet_names: HashSet<String> = HashSet::new();

    for p in &wanted {
        match *p {
            "cover" => {
                render_cover_sheet(&mut wb, &month, &site)?;
                used_sheet_names.insert("표지".to_string());
            }
            "gapji" => {
                render_gapji_sheet(&mut wb, data_dir, &month, &site)?;
                used_sheet_names.insert("갑지".to_string());
            }
            "eulji" => {
                render_eulji_sheet(&mut wb, &month)?;
                used_sheet_names.insert("을지".to_string());
            }
            "photos" => {
                if !site_photos.is_empty() {
                    let (pb_items, pb_fields) = build_photoboard_items(
                        &site_photos,
                        "site",
                        "cover",
                        site_date_mode,
                        Some(&item_dates),
                        Some(&ev_dates),
                    );
                    used_sheet_names.insert("공사사진첩".to_string());
                    write_photoboard_sheet(
                        &mut wb,
                        data_dir,
                        "공사사진첩",
                        &pb_items,
                        &proj_name,
                        "",
                        &pb_fields,
                        2,
                    )?;
                }
            }
            "evidence" => {
                let groups = group_evidence_boards(&month, &ev_photos);
                for g in groups {
                    let sheet_name = sanitize_sheet_name(&g.name, &mut used_sheet_names);
                    let (pb_items, pb_fields) = build_photoboard_items(
                        &g.photos,
                        "evidence",
                        &g.fit_mode,
                        &g.date_mode,
                        Some(&item_dates),
                        None,
                    );
                    write_photoboard_sheet(
                        &mut wb,
                        data_dir,
                        &sheet_name,
                        &pb_items,
                        &proj_name,
                        &g.name,
                        &pb_fields,
                        g.per_page,
                    )?;
                }
            }
            _ => {}
        }
    }

    if wb.worksheets().is_empty() {
        return Err(api_err(400, "선택한 항목에 내보낼 내용이 없습니다."));
    }

    let bytes = wb.save_to_buffer().map_err(map_xlsx_err)?;
    Ok((default_filename, bytes))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::periodic::repo::{create_item, create_month, create_site};
    use crate::periodic::signature::upload_signature;
    use base64::{engine::general_purpose::STANDARD, Engine as _};
    use image::{DynamicImage, Rgba, RgbaImage};
    use serde_json::json;
    use std::path::PathBuf;

    fn make_temp_dir(tag: &str) -> PathBuf {
        let p = std::env::temp_dir().join(format!("dayrep_xlsx_{}_{}", tag, std::process::id()));
        let _ = std::fs::remove_dir_all(&p);
        std::fs::create_dir_all(&p).unwrap();
        p
    }

    #[test]
    fn export_xlsx_three_sheets_with_signature_and_rejects_photos_only() {
        let tmp = make_temp_dir("3sheets");
        let s = create_site(
            &tmp,
            json!({
                "name": "합성\n엑셀현장",
                "company": "합성건설",
                "safety_budget": 1000000,
                "safety_manager": "홍길동",
                "site_manager": "김철수"
            }),
        )
        .unwrap();
        let sid = s["id"].as_i64().unwrap();
        let m = create_month(&tmp, sid, json!({ "ym": "2026-10", "progress_rate": 0.25 })).unwrap();
        let mid = m["id"].as_i64().unwrap();
        for i in 1..=25 {
            create_item(
                &tmp,
                mid,
                json!({
                    "category": (i % 9) + 1,
                    "used_date": "2026-10-05",
                    "description": format!("합성항목 {}", i),
                    "qty": 1,
                    "unit_price": 10000,
                    "amount": 10000
                }),
            )
            .unwrap();
        }

        // 합성 서명 업로드
        let mut sig = RgbaImage::from_pixel(40, 20, Rgba([255, 255, 255, 255]));
        for x in 10..30 {
            sig.put_pixel(x, 10, Rgba([0, 0, 0, 255]));
        }
        let mut sbuf = Vec::new();
        DynamicImage::ImageRgba8(sig)
            .write_to(&mut Cursor::new(&mut sbuf), ImageFormat::Png)
            .unwrap();
        upload_signature(&tmp, sid, "safety", json!({ "file_name": "s.png", "data": STANDARD.encode(&sbuf) })).unwrap();

        // 사진 0장일 때 photos 만 선택 시 400 (내보낼 내용 없음)
        let err = export_month_xlsx(&tmp, mid, &["photos".to_string()]).unwrap_err();
        assert!(err.contains("400"));

        // 3시트 생성 확인
        let (fname, bytes) = export_month_xlsx(
            &tmp,
            mid,
            &["cover".to_string(), "gapji".to_string(), "eulji".to_string()],
        )
        .unwrap();
        assert!(fname.ends_with(".xlsx"));
        assert!(bytes.starts_with(b"PK"));
        // ZIP 내부에 xl/workbook.xml, xl/media/image1.png 포함 여부 확인
        let as_lossy = String::from_utf8_lossy(&bytes);
        assert!(as_lossy.contains("xl/workbook.xml"));
        assert!(as_lossy.contains("xl/media/image1.png"));

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn photoboard_pure_helpers_and_sheet_name_sanitization() {
        let mut used = HashSet::new();
        assert_eq!(sanitize_sheet_name("", &mut used), "증빙");
        assert_eq!(sanitize_sheet_name("", &mut used), "증빙(2)");
        assert_eq!(sanitize_sheet_name("[A]:B*C?D/E\\F", &mut used), "증빙_ABCDEF");
        let long_name = "가나다라마바사아자차카타파하가나다라마바사아자차카타파하12345";
        let s1 = sanitize_sheet_name(long_name, &mut used);
        assert_eq!(s1.chars().count(), 31);
        let s2 = sanitize_sheet_name(long_name, &mut used);
        assert!(s2.ends_with("(2)"));
        assert_eq!(s2.chars().count(), 31);

        let ev_rows = vec![
            json!({ "id": 1, "kind": "evidence", "file_path": "a.jpg", "taken_date": "2026-10-05", "amount": 55000, "content": "안전화", "rotation": 90 }),
            json!({ "id": 2, "kind": "evidence", "file_path": "b.jpg", "taken_date": "2026-10-06", "amount": null, "content": "무금액", "rotation": 0 }),
        ];
        let (items, fields) = build_photoboard_items(&ev_rows, "evidence", "fit", "user", None, None);
        assert_eq!(fields.len(), 3);
        assert_eq!(items[0].custom1, "2026.10.05");
        assert_eq!(items[0].custom2, "₩55,000");
        assert_eq!(items[1].custom2, "");
        assert_eq!(items[0].crop_mode, CropMode::Fit);
    }

    #[test]
    fn export_xlsx_with_site_photos_and_evidence_boards_and_missing_file_resilience() {
        use crate::periodic::photos::{update_photo, upload_photo};
        use crate::periodic::repo::create_evidence_board;

        let tmp = make_temp_dir("pb_all");
        let s = create_site(
            &tmp,
            json!({
                "name": "합성\n사진현장",
                "company": "합성건설",
                "safety_budget": 1_000_000,
                "safety_manager": "홍길동",
                "site_manager": "김철수"
            }),
        )
        .unwrap();
        let sid = s["id"].as_i64().unwrap();
        let m = create_month(&tmp, sid, json!({ "ym": "2026-10", "progress_rate": 0.25 })).unwrap();
        let mid = m["id"].as_i64().unwrap();
        let item = create_item(
            &tmp,
            mid,
            json!({
                "category": 1,
                "used_date": "2026-10-03",
                "description": "안전모 구입",
                "qty": 1,
                "unit_price": 120000,
                "amount": 120000
            }),
        )
        .unwrap();
        let item_id = item["id"].as_i64().unwrap();

        let make_png = |r: u8, g: u8, b: u8| -> String {
            let img = RgbaImage::from_pixel(120, 90, Rgba([r, g, b, 255]));
            let mut buf = Vec::new();
            DynamicImage::ImageRgba8(img)
                .write_to(&mut Cursor::new(&mut buf), ImageFormat::Png)
                .unwrap();
            STANDARD.encode(&buf)
        };

        // site 사진 3장 (홀수 + rotation 90 포함)
        for idx in 1..=3 {
            let p = upload_photo(
                &tmp,
                mid,
                json!({
                    "kind": "site",
                    "file_name": format!("site_{}.png", idx),
                    "data": make_png(40 * idx as u8, 100, 180)
                }),
            )
            .unwrap();
            let mut upd = json!({
                "taken_date": format!("2026-10-0{}", idx),
                "location": format!("{}공구", idx),
                "content": format!("현장점검 {}", idx)
            });
            if idx == 1 {
                upd["rotation"] = json!(90);
            }
            update_photo(&tmp, p["id"].as_i64().unwrap(), upd).unwrap();
        }

        // 기본 증빙 2장 (금액 있음 / 없음)
        let ev1 = upload_photo(
            &tmp,
            mid,
            json!({
                "kind": "evidence",
                "file_name": "ev_basic_1.png",
                "data": make_png(200, 80, 60)
            }),
        )
        .unwrap();
        update_photo(
            &tmp,
            ev1["id"].as_i64().unwrap(),
            json!({
                "taken_date": "2026-10-03",
                "item_id": item_id,
                "amount": 120000,
                "content": "세금계산서"
            }),
        )
        .unwrap();
        let ev2 = upload_photo(
            &tmp,
            mid,
            json!({
                "kind": "evidence",
                "file_name": "ev_basic_2.png",
                "data": make_png(80, 200, 60)
            }),
        )
        .unwrap();
        update_photo(
            &tmp,
            ev2["id"].as_i64().unwrap(),
            json!({
                "taken_date": "2026-10-04",
                "content": "거래명세서(금액없음)"
            }),
        )
        .unwrap();

        // 추가 증빙보드 1개 (per_page 1, fit) + 빈 보드 1개 (0장 생략 확인)
        let b1 = create_evidence_board(
            &tmp,
            mid,
            json!({ "name": "안전교육[1]/특수", "per_page": 1, "fit_mode": "fit" }),
        )
        .unwrap();
        let _b_empty = create_evidence_board(
            &tmp,
            mid,
            json!({ "name": "빈보드", "per_page": 2, "fit_mode": "cover" }),
        )
        .unwrap();
        let ev_b = upload_photo(
            &tmp,
            mid,
            json!({
                "kind": "evidence",
                "file_name": "ev_board_1.png",
                "data": make_png(60, 120, 220),
                "board_id": b1["id"].as_i64().unwrap()
            }),
        )
        .unwrap();
        update_photo(
            &tmp,
            ev_b["id"].as_i64().unwrap(),
            json!({
                "taken_date": "2026-10-10",
                "amount": 45000,
                "content": "추가보드 증빙"
            }),
        )
        .unwrap();

        // 누락 파일 1건 테스트 (실제 파일 삭제 후 크래시 없이 통과해야 함)
        let ev_missing = upload_photo(
            &tmp,
            mid,
            json!({
                "kind": "evidence",
                "file_name": "ev_missing.png",
                "data": make_png(10, 10, 10),
                "board_id": b1["id"].as_i64().unwrap(),
                "taken_date": "2026-10-11",
                "content": "파일누락"
            }),
        )
        .unwrap();
        let rel = ev_missing["file_path"].as_str().unwrap();
        let _ = std::fs::remove_file(crate::periodic::periodic_dir(&tmp).join(rel));
        let _ = ev_b;

        let (_fname, bytes) = export_month_xlsx(
            &tmp,
            mid,
            &[
                "cover".to_string(),
                "gapji".to_string(),
                "eulji".to_string(),
                "photos".to_string(),
                "evidence".to_string(),
            ],
        )
        .unwrap();
        assert!(bytes.starts_with(b"PK"));
        if let Ok(p) = std::env::var("DAYREP_DUMP_XLSX") {
            let _ = std::fs::write(p, &bytes);
        }

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn export_xlsx_bulk_60_photos_performance() {
        use crate::periodic::photos::upload_photo;

        let tmp = make_temp_dir("pb_60");
        let s = create_site(&tmp, json!({ "name": "대량합성현장", "safety_budget": 5_000_000 })).unwrap();
        let m = create_month(&tmp, s["id"].as_i64().unwrap(), json!({ "ym": "2026-10" })).unwrap();
        let mid = m["id"].as_i64().unwrap();

        let img = RgbaImage::from_pixel(100, 80, Rgba([90, 140, 200, 255]));
        let mut buf = Vec::new();
        DynamicImage::ImageRgba8(img)
            .write_to(&mut Cursor::new(&mut buf), ImageFormat::Png)
            .unwrap();
        let b64 = STANDARD.encode(&buf);

        for idx in 0..60 {
            upload_photo(
                &tmp,
                mid,
                json!({
                    "kind": if idx < 30 { "site" } else { "evidence" },
                    "file_name": format!("p_{}.png", idx),
                    "data": &b64,
                    "taken_date": "2026-10-15",
                    "content": format!("합성 {}", idx)
                }),
            )
            .unwrap();
        }

        let t0 = std::time::Instant::now();
        let (_fname, bytes) = export_month_xlsx(
            &tmp,
            mid,
            &["photos".to_string(), "evidence".to_string()],
        )
        .unwrap();
        let elapsed_ms = t0.elapsed().as_millis();
        assert!(bytes.len() > 10_000);
        println!("DR87_BULK_60: bytes={} elapsed_ms={}", bytes.len(), elapsed_ms);

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn photoboard_box_fits_within_table_for_all_four_combinations() {
        for per_page in [1i64, 2i64] {
            for row_count in [1usize, 2usize] {
                let heights = photoboard_slot_row_heights(per_page, row_count);
                let b = compute_photoboard_box(&PHOTOBOARD_COL_WIDTHS, &heights, PHOTOBOARD_MARGIN_PX);
                assert_eq!(b.box_w, 613);
                let expected_mx = PHOTOBOARD_MARGIN_PX + ((b.box_w * 3) / 100).max(PHOTOBOARD_EXTRA_MARGIN_X_MIN);
                let expected_my = PHOTOBOARD_MARGIN_PX + ((b.box_h * 2) / 100).max(PHOTOBOARD_EXTRA_MARGIN_Y_MIN);
                assert!(b.col_off_px >= expected_mx);
                assert!(b.row_off_px >= expected_my);
                assert!(b.col_off_px + b.target_img_w <= b.box_w - expected_mx);
                assert!(b.row_off_px + b.target_img_h <= b.box_h - expected_my);
                // col_off_px가 첫 번째 열(col 0) 폭을 넘지 않아야 함
                assert!(b.col_off_px < col_width_to_px(PHOTOBOARD_COL_WIDTHS[0]));
                let scale = fit_print_scale(b.box_w, 96, 0.63, 0.55);
                let printable_px = (8.2677 - 0.63 - 0.55) * 96.0;
                assert!((b.box_w as f64) * (scale as f64) / 100.0 <= printable_px);
            }
        }
        // 극단적으로 넓은 상자는 print_scale이 자동 축소되는지 확인
        assert!(fit_print_scale(1000, 96, 0.63, 0.55) < 96);
    }

    #[test]
    fn export_xlsx_photoboard_wide_and_tall_images_and_optional_dump() {
        use crate::periodic::photos::upload_photo;
        let tmp = std::env::temp_dir().join(format!(
            "dayrep_xlsx_dr105_{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let _ = std::fs::create_dir_all(&tmp);
        let s = create_site(&tmp, json!({ "name": "합성사진대지현장", "safety_budget": 1_000_000 })).unwrap();
        let m = create_month(&tmp, s["id"].as_i64().unwrap(), json!({ "ym": "2026-12" })).unwrap();
        let mid = m["id"].as_i64().unwrap();

        let encode_png = |w: u32, h: u32, rgba: [u8; 4]| -> String {
            let img = RgbaImage::from_pixel(w, h, Rgba(rgba));
            let mut buf = Vec::new();
            DynamicImage::ImageRgba8(img)
                .write_to(&mut Cursor::new(&mut buf), ImageFormat::Png)
                .unwrap();
            STANDARD.encode(&buf)
        };
        let wide_b64 = encode_png(1200, 300, [40, 120, 200, 255]);
        let tall_b64 = encode_png(300, 1200, [200, 100, 50, 255]);

        let p_wide = upload_photo(&tmp, mid, json!({ "kind": "site", "file_name": "wide.png", "data": &wide_b64, "taken_date": "2026-12-01", "location": "가로긴사진" })).unwrap();
        let p_tall = upload_photo(&tmp, mid, json!({ "kind": "site", "file_name": "tall.png", "data": &tall_b64, "taken_date": "2026-12-02", "location": "세로긴사진" })).unwrap();
        upload_photo(&tmp, mid, json!({ "kind": "evidence", "file_name": "ev_wide.png", "data": &wide_b64, "taken_date": "2026-12-03", "content": "거래명세서" })).unwrap();

        let (_fname, bytes) = export_month_xlsx(
            &tmp,
            mid,
            &["photos".to_string(), "evidence".to_string()],
        )
        .unwrap();
        assert!(bytes.len() > 5_000);

        if let Ok(dump_path) = std::env::var("DAYREP_DUMP_XLSX") {
            if !dump_path.trim().is_empty() {
                let mut wb = Workbook::new();
                let items = vec![
                    PhotoboardItem {
                        file_path: p_wide["file_path"].as_str().unwrap().to_string(),
                        location: "가로긴".to_string(),
                        date_str: "2026-12-01".to_string(),
                        content: "가로긴증빙".to_string(),
                        custom1: String::new(),
                        custom2: String::new(),
                        rotation: 0,
                        crop_mode: CropMode::Fit,
                    },
                    PhotoboardItem {
                        file_path: p_tall["file_path"].as_str().unwrap().to_string(),
                        location: "세로긴".to_string(),
                        date_str: "2026-12-02".to_string(),
                        content: "세로긴증빙".to_string(),
                        custom1: String::new(),
                        custom2: String::new(),
                        rotation: 0,
                        crop_mode: CropMode::Fit,
                    },
                ];
                let f2 = vec![
                    FieldSpec { key: "location", label: "위치" },
                    FieldSpec { key: "date_str", label: "일자" },
                ];
                let f3 = vec![
                    FieldSpec { key: "location", label: "위치" },
                    FieldSpec { key: "date_str", label: "일자" },
                    FieldSpec { key: "content", label: "내용" },
                ];
                write_photoboard_sheet(&mut wb, &tmp, "p1_r1", &items, "합성현장", "", &f2, 1).unwrap();
                write_photoboard_sheet(&mut wb, &tmp, "p1_r2", &items, "합성현장", "", &f3, 1).unwrap();
                write_photoboard_sheet(&mut wb, &tmp, "p2_r1", &items, "합성현장", "", &f2, 2).unwrap();
                write_photoboard_sheet(&mut wb, &tmp, "p2_r2", &items, "합성현장", "", &f3, 2).unwrap();
                let dump_bytes = wb.save_to_buffer().unwrap();
                std::fs::write(&dump_path, &dump_bytes).unwrap();
            }
        }
        let _ = std::fs::remove_dir_all(&tmp);
    }
}
