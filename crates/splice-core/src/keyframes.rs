use crate::model::{Clip, ColorAdjust, EasingType, Keyframe, KeyframeProperty, Transform};

/// Apply an easing curve to a normalized progress `t` in `[0.0, 1.0]`.
pub fn apply_easing(t: f32, easing: EasingType) -> f32 {
    let t = t.clamp(0.0, 1.0);
    match easing {
        EasingType::Linear => t,
        EasingType::EaseIn => t * t,
        EasingType::EaseOut => 1.0 - (1.0 - t) * (1.0 - t),
        EasingType::EaseInOut => {
            if t < 0.5 {
                2.0 * t * t
            } else {
                1.0 - (-2.0 * t + 2.0).powi(2) / 2.0
            }
        }
    }
}

/// Evaluate a single animated `KeyframeProperty` at `clip_local_ms`.
/// Returns `fallback` if no keyframes exist for `property`.
pub fn evaluate_keyframe(
    keyframes: &[Keyframe],
    property: KeyframeProperty,
    clip_local_ms: u64,
    fallback: f32,
) -> f32 {
    let mut matching: Vec<&Keyframe> = keyframes
        .iter()
        .filter(|kf| kf.property == property)
        .collect();

    if matching.is_empty() {
        return fallback;
    }

    matching.sort_by_key(|kf| kf.time_ms);

    if clip_local_ms <= matching[0].time_ms {
        return matching[0].value;
    }
    let last = matching[matching.len() - 1];
    if clip_local_ms >= last.time_ms {
        return last.value;
    }

    for pair in matching.windows(2) {
        let k0 = pair[0];
        let k1 = pair[1];
        if clip_local_ms >= k0.time_ms && clip_local_ms <= k1.time_ms {
            let span = k1.time_ms.saturating_sub(k0.time_ms);
            if span == 0 {
                return k1.value;
            }
            let raw_t = (clip_local_ms - k0.time_ms) as f32 / (span as f32);
            let easing = if k0.easing != EasingType::Linear {
                k0.easing
            } else {
                k1.easing
            };
            let eased = apply_easing(raw_t, easing);
            return k0.value + (k1.value - k0.value) * eased;
        }
    }

    fallback
}

/// Evaluate a clip's `Transform` at `clip_local_ms`, overriding base values with any keyframes.
pub fn evaluate_clip_transform(clip: &Clip, clip_local_ms: u64) -> Transform {
    Transform {
        x: evaluate_keyframe(
            &clip.keyframes,
            KeyframeProperty::X,
            clip_local_ms,
            clip.transform.x,
        ),
        y: evaluate_keyframe(
            &clip.keyframes,
            KeyframeProperty::Y,
            clip_local_ms,
            clip.transform.y,
        ),
        scale_x: evaluate_keyframe(
            &clip.keyframes,
            KeyframeProperty::ScaleX,
            clip_local_ms,
            clip.transform.scale_x,
        ),
        scale_y: evaluate_keyframe(
            &clip.keyframes,
            KeyframeProperty::ScaleY,
            clip_local_ms,
            clip.transform.scale_y,
        ),
        rotation: evaluate_keyframe(
            &clip.keyframes,
            KeyframeProperty::Rotation,
            clip_local_ms,
            clip.transform.rotation,
        ),
        opacity: evaluate_keyframe(
            &clip.keyframes,
            KeyframeProperty::Opacity,
            clip_local_ms,
            clip.transform.opacity,
        )
        .clamp(0.0, 1.0),
    }
}

/// Evaluate a clip's `ColorAdjust` at `clip_local_ms`, overriding base values with any keyframes.
pub fn evaluate_clip_color(clip: &Clip, clip_local_ms: u64) -> ColorAdjust {
    ColorAdjust {
        brightness: evaluate_keyframe(
            &clip.keyframes,
            KeyframeProperty::Brightness,
            clip_local_ms,
            clip.color.brightness,
        ),
        contrast: evaluate_keyframe(
            &clip.keyframes,
            KeyframeProperty::Contrast,
            clip_local_ms,
            clip.color.contrast,
        ),
        saturation: evaluate_keyframe(
            &clip.keyframes,
            KeyframeProperty::Saturation,
            clip_local_ms,
            clip.color.saturation,
        ),
    }
}

/// Evaluate a clip's effective audio volume at `clip_local_ms` (0.0 when muted).
pub fn evaluate_clip_volume(clip: &Clip, clip_local_ms: u64) -> f32 {
    if clip.audio.muted {
        return 0.0;
    }
    evaluate_keyframe(
        &clip.keyframes,
        KeyframeProperty::Volume,
        clip_local_ms,
        clip.audio.volume,
    )
    .max(0.0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn easing_curves_match_expected_midpoints() {
        assert!((apply_easing(0.5, EasingType::Linear) - 0.5).abs() < 1e-6);
        assert!((apply_easing(0.5, EasingType::EaseIn) - 0.25).abs() < 1e-6);
        assert!((apply_easing(0.5, EasingType::EaseOut) - 0.75).abs() < 1e-6);
        assert!((apply_easing(0.5, EasingType::EaseInOut) - 0.5).abs() < 1e-6);
        assert!((apply_easing(0.25, EasingType::EaseInOut) - 0.125).abs() < 1e-6);
        assert!((apply_easing(0.75, EasingType::EaseInOut) - 0.875).abs() < 1e-6);
    }

    #[test]
    fn keyframe_interpolation_clamps_and_eases() {
        let kfs = vec![
            Keyframe {
                time_ms: 1000,
                property: KeyframeProperty::Opacity,
                value: 0.0,
                easing: EasingType::EaseIn,
            },
            Keyframe {
                time_ms: 2000,
                property: KeyframeProperty::Opacity,
                value: 1.0,
                easing: EasingType::Linear,
            },
        ];

        assert_eq!(evaluate_keyframe(&kfs, KeyframeProperty::Opacity, 500, 0.8), 0.0);
        assert!((evaluate_keyframe(&kfs, KeyframeProperty::Opacity, 1500, 0.8) - 0.25).abs() < 1e-5);
        assert_eq!(evaluate_keyframe(&kfs, KeyframeProperty::Opacity, 2500, 0.8), 1.0);
        // Unrelated property falls back
        assert_eq!(evaluate_keyframe(&kfs, KeyframeProperty::X, 1500, 42.0), 42.0);
    }

    #[test]
    fn clip_evaluators_combine_base_and_keyframes() {
        let mut clip = Clip::new_media("a1", "Test", 0, 5000);
        clip.transform.x = 10.0;
        clip.color.saturation = 1.2;
        clip.audio.volume = 0.8;
        clip.keyframes.push(Keyframe {
            time_ms: 0,
            property: KeyframeProperty::X,
            value: 0.0,
            easing: EasingType::Linear,
        });
        clip.keyframes.push(Keyframe {
            time_ms: 1000,
            property: KeyframeProperty::X,
            value: 100.0,
            easing: EasingType::Linear,
        });
        clip.keyframes.push(Keyframe {
            time_ms: 0,
            property: KeyframeProperty::Volume,
            value: 0.5,
            easing: EasingType::Linear,
        });
        clip.keyframes.push(Keyframe {
            time_ms: 1000,
            property: KeyframeProperty::Volume,
            value: 1.5,
            easing: EasingType::Linear,
        });

        let tr = evaluate_clip_transform(&clip, 500);
        assert!((tr.x - 50.0).abs() < 1e-5);
        assert_eq!(tr.scale_x, 1.0);

        let col = evaluate_clip_color(&clip, 500);
        assert_eq!(col.saturation, 1.2);

        assert!((evaluate_clip_volume(&clip, 500) - 1.0).abs() < 1e-5);
        clip.audio.muted = true;
        assert_eq!(evaluate_clip_volume(&clip, 500), 0.0);
    }
}
