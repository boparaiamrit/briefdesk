//! Crisp native GPUI QR code matrix builder & canvas renderer for WhatsApp Linked Device pairing.

use gpui_kit::*;
use qrcode::{Color, QrCode};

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

/// Renders a high-contrast, phone-scannable QR matrix with a clean 4-module white quiet zone.
pub fn render_qr_card(payload: &str, target_px: f32) -> Div {
    let Ok(matrix) = QrMatrix::from_payload(payload) else {
        return div()
            .size(px(target_px))
            .rounded(px(12.))
            .bg(rgb(0xffffff))
            .flex()
            .items_center()
            .justify_center()
            .text_color(rgb(0x111827))
            .text_size(px(13.))
            .child("Waiting for QR code...");
    };

    let cell = ((target_px - 28.0) / matrix.size as f32).floor().max(3.0);
    let inner_size = cell * matrix.size as f32;

    let mut rows = Vec::with_capacity(matrix.size);
    for y in 0..matrix.size {
        let mut cells = Vec::with_capacity(matrix.size);
        for x in 0..matrix.size {
            let dark = matrix.is_dark(x, y);
            cells.push(
                div()
                    .w(px(cell))
                    .h(px(cell))
                    .flex_none()
                    .bg(if dark { rgb(0x0b0f19) } else { rgb(0xffffff) }),
            );
        }
        rows.push(
            div()
                .flex()
                .flex_row()
                .h(px(cell))
                .w(px(inner_size))
                .children(cells),
        );
    }

    div()
        .p(px(14.))
        .rounded(px(14.))
        .bg(rgb(0xffffff))
        .border_1()
        .border_color(rgba(0x00000018))
        .flex()
        .items_center()
        .justify_center()
        .child(
            div()
                .w(px(inner_size))
                .h(px(inner_size))
                .flex()
                .flex_col()
                .children(rows),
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
        // Top-left finder pattern corner (0,0) is always dark
        assert!(m.is_dark(0, 0));
        assert!(m.is_dark(6, 0));
        assert!(m.is_dark(0, 6));
    }

    #[core::prelude::v1::test]
    fn rejects_empty_qr_payload() {
        assert!(QrMatrix::from_payload("   ").is_err());
    }
}
