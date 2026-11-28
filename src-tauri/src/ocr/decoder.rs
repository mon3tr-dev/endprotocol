use super::error::OcrError;

pub struct DecodedText {
    pub text: String,
    pub confidence: f32,
}

pub fn decode_ctc(
    values: &[f32],
    time_steps: usize,
    classes: usize,
    dictionary: &[String],
) -> Result<DecodedText, OcrError> {
    if classes != dictionary.len() + 1 {
        return Err(OcrError::Tensor(format!(
            "model emits {classes} classes but the dictionary requires {}",
            dictionary.len() + 1
        )));
    }
    if time_steps.checked_mul(classes) != Some(values.len()) {
        return Err(OcrError::Tensor(
            "output data length does not match its shape".to_string(),
        ));
    }

    let mut text = String::new();
    let mut confidence_sum = 0.0_f32;
    let mut emitted = 0_usize;
    let mut previous_class = 0_usize;

    for row in values.chunks_exact(classes) {
        let mut best_class = 0_usize;
        let mut best_probability = f32::NEG_INFINITY;
        for (index, probability) in row.iter().copied().enumerate() {
            if !probability.is_finite() || !(0.0..=1.0).contains(&probability) {
                return Err(OcrError::Tensor(
                    "recognition output is not a finite probability tensor".to_string(),
                ));
            }
            if probability > best_probability {
                best_probability = probability;
                best_class = index;
            }
        }

        if best_class != 0 && best_class != previous_class {
            let character = dictionary.get(best_class - 1).ok_or_else(|| {
                OcrError::Tensor(format!(
                    "model emitted class {best_class} outside the character dictionary"
                ))
            })?;
            text.push_str(character);
            confidence_sum += best_probability;
            emitted += 1;
        }
        previous_class = best_class;
    }

    Ok(DecodedText {
        text,
        confidence: if emitted == 0 {
            0.0
        } else {
            confidence_sum / emitted as f32
        },
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ctc_collapses_repeats_but_keeps_repeats_after_blank() {
        let output = [
            0.05, 0.90, 0.05, 0.05, 0.80, 0.15, 0.90, 0.05, 0.05, 0.20, 0.75, 0.05,
        ];
        let decoded = decode_ctc(&output, 4, 3, &["A".to_string(), "B".to_string()])
            .expect("valid CTC output");
        assert_eq!(decoded.text, "AA");
        assert!((decoded.confidence - 0.825).abs() < 0.001);
    }

    #[test]
    fn rejects_output_that_does_not_match_dictionary() {
        assert!(decode_ctc(&[0.2, 0.8], 1, 2, &[]).is_err());
    }

    #[test]
    fn dictionary_entry_can_contain_multiple_unicode_scalars() {
        let decoded = decode_ctc(&[0.1, 0.9], 1, 2, &["ab".to_string()])
            .expect("valid multi-scalar dictionary entry");
        assert_eq!(decoded.text, "ab");
    }
}
