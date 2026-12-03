#!/usr/bin/env bash
set -euo pipefail

# One-time CI/server script to download and convert vasista22/whisper-tamil-small
# into INT8 CTranslate2 format (~240 MB) under ./models/whisper-ta-small.

OUT_DIR="${1:-./models/whisper-ta-small}"

echo "Converting vasista22/whisper-tamil-small -> ${OUT_DIR} (INT8 CTranslate2)..."
python -m pip install --no-cache-dir transformers torch ctranslate2 huggingface_hub
python -m ctranslate2.converters.transformers \
  --model vasista22/whisper-tamil-small \
  --output_dir "${OUT_DIR}" \
  --quantization int8 \
  --copy_files tokenizer.json preprocessor_config.json \
  --force

echo "Done. Contents of ${OUT_DIR}:"
ls -lh "${OUT_DIR}"
