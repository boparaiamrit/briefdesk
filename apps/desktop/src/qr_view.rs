//! Crisp native GPUI QR code matrix + raster PNG renderer for WhatsApp Linked Device pairing.

use gpui_kit::*;
use image::{ImageBuffer, ImageFormat as ImgFmt, Rgba};
use qrcode::{Color, QrCode};
use std::io::Cursor;
use std::sync::{Arc, Mutex, OnceLock};

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct QrMatrix {
    pub size: usize,
    pub modules: Vec<bool>,
}

impl QrMatrix {
    pub fn from_payload(payload: &str) -> Result<Self, String> {
        if payload.trim().is_empty() {
            return Err("QR payload is empty".into());
        }
        let code = QrCode::new(payload.as_bytes()).map_err(|e| format!("QR encode error: {e}"))?;
        let size = code.width();
        let mut modules = Vec::with_capacity(size * size);
        for y in 0..size {
            for x in 0..size {
                modules.push(code[(x, y)] == Color::Dark);
            }
        }
        Ok(Self { size, modules })
    }

    pub fn is_dark(&self, x: usize, y: usize) -> bool {
        self.modules.get(y * self.size + x).copied().unwrap_or(false)
    }
}

/// Encodes the QR payload into a sharp, pixel-exact lossless PNG with a symmetric 4-module
/// pure-white quiet zone on all four sides (guaranteed phone-camera readability).
pub fn build_qr_png(payload: &str) -> Result<Vec<u8>, String> {
    let matrix = QrMatrix::from_payload(payload)?;
    let quiet: usize = 4;
    let total_modules = matrix.size + quiet * 2;
    let scale: usize = if total_modules <= 45 { 6 } else { 4 };
    let img_px = (total_modules * scale) as u32;

    let white = Rgba([255u8, 255, 255, 255]);
    let dark = Rgba([11u8, 15, 25, 255]);
    let mut buf = ImageBuffer::from_pixel(img_px, img_px, white);

    for my in 0..matrix.size {
        for mx in 0..matrix.size {
            if matrix.is_dark(mx, my) {
                let x0 = ((mx + quiet) * scale) as u32;
                let y0 = ((my + quiet) * scale) as u32;
                for dy in 0..scale as u32 {
                    for dx in 0..scale as u32 {
                        buf.put_pixel(x0 + dx, y0 + dy, dark);
                    }
                }
            }
        }
    }

    let mut out = Cursor::new(Vec::new());
    buf.write_to(&mut out, ImgFmt::Png)
        .map_err(|e| format!("QR PNG encode error: {e}"))?;
    Ok(out.into_inner())
}

fn cached_qr_image(payload: &str) -> Option<Arc<Image>> {
    static CACHE: OnceLock<Mutex<Option<(String, Arc<Image>)>>> = OnceLock::new();
    let lock = CACHE.get_or_init(|| Mutex::new(None));
    if let Ok(guard) = lock.lock()
        && let Some((ref key, ref img_arc)) = *guard
        && key == payload
    {
        return Some(Arc::clone(img_arc));
    }
    let png = build_qr_png(payload).ok()?;
    let image = Arc::new(Image::from_bytes(ImageFormat::Png, png));
    if let Ok(mut guard) = lock.lock() {
        *guard = Some((payload.to_string(), Arc::clone(&image)));
    }
    Some(image)
}

/// Renders a perfectly centered, high-contrast raster PNG QR code inside a crisp white card.
pub fn render_qr_card(payload: &str, card_px: f32) -> Div {
    let inner_px = (card_px - 20.0).max(160.0);
    let Some(qr_img) = cached_qr_image(payload) else {
        return div()
            .w(px(card_px))
            .h(px(card_px))
            .flex_none()
            .rounded(px(14.))
            .bg(rgb(0xffffff))
            .flex()
            .items_center()
            .justify_center()
            .text_color(rgb(0x111827))
            .text_size(px(13.))
            .child("Generating QR code...");
    };

    div()
        .w(px(card_px))
        .h(px(card_px))
        .flex_none()
        .p(px(10.))
        .rounded(px(14.))
        .bg(rgb(0xffffff))
        .border_1()
        .border_color(rgba(0x00000018))
        .flex()
        .items_center()
        .justify_center()
        .child(
            img(ImageSource::Image(qr_img))
                .w(px(inner_px))
                .h(px(inner_px))
                .flex_none(),
        )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[core::prelude::v1::test]
    fn builds_valid_square_qr_matrix_for_whatsapp_payload() {
        let payload = "2@aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789,pubkey123,identity456,adv789";
        let m = QrMatrix::from_payload(payload).expect("valid QR");
        assert!(m.size >= 21, "QR version 1+ must be at least 21x21");
        assert_eq!(m.modules.len(), m.size * m.size);
        assert!(m.is_dark(0, 0));
        assert!(m.is_dark(6, 0));
        assert!(m.is_dark(0, 6));
    }

    #[core::prelude::v1::test]
    fn rejects_empty_qr_payload() {
        assert!(QrMatrix::from_payload("   ").is_err());
    }

    #[core::prelude::v1::test]
    fn builds_centered_qr_png_with_symmetric_white_quiet_zone_for_long_whatsapp_payload() {
        let payload = "2@".to_string() + &"A".repeat(275);
        let png = build_qr_png(&payload).expect("valid QR PNG");
        assert!(png.starts_with(&[0x89, b'P', b'N', b'G']), "must be valid PNG header");
        let img = image::load_from_memory(&png).expect("decodable PNG").to_rgba8();
        assert_eq!(img.width(), img.height(), "QR PNG must be perfectly square");
        assert!(img.width() >= 200, "QR PNG must be crisp high-res");
        for (x, y) in [
            (0, 0),
            (img.width() - 1, 0),
            (0, img.height() - 1),
            (img.width() - 1, img.height() - 1),
        ] {
            assert_eq!(img.get_pixel(x, y).0, [255, 255, 255, 255]);
        }
    }
}
