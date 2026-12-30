"""Parse one image with the local PaddleOCR-VL 1.6 GPU pipeline."""
import argparse
from ocr_engine import create_pipeline
import time
from pathlib import Path


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('image', type=Path)
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--models', type=Path, help='Directory containing the two official model folders')
    args = parser.parse_args()
    if not args.image.is_file():
        parser.error(f'Image does not exist: {args.image}')

    start = time.perf_counter()
    pipeline = create_pipeline(args.models)
    print(f'Initialization: {time.perf_counter() - start:.2f} s', flush=True)
    args.output.mkdir(parents=True, exist_ok=True)
    start = time.perf_counter()
    count = 0
    for result in pipeline.predict(str(args.image.resolve())):
        result.save_to_json(save_path=str(args.output.resolve()))
        result.save_to_markdown(save_path=str(args.output.resolve()))
        count += 1
    if not count:
        raise RuntimeError('PaddleOCR returned no result.')
    print(f'Parsed {count} image(s) in {time.perf_counter() - start:.2f} s on GPU.', flush=True)


if __name__ == '__main__':
    main()
