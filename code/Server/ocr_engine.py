"""One lazily loaded GPU pipeline for the local OCR worker."""
from io import BytesIO
import os
from pathlib import Path


def create_pipeline(models=None):
    cache = models.parent if models else Path(__file__).resolve().parent / '.ocr-cache'
    os.environ.setdefault('PADDLE_PDX_CACHE_HOME', str(cache / 'paddlex'))
    os.environ.setdefault('HF_HOME', str(cache / 'huggingface'))
    os.environ.setdefault('PADDLE_PDX_MODEL_SOURCE', 'bos')
    options = {}
    if models:
        model = models / 'PaddleOCR-VL-1.6'
        layout = models / 'PP-DocLayoutV3'
        if not (model / 'model.safetensors').is_file() or not (layout / 'inference.pdiparams').is_file():
            raise RuntimeError('缺少 OCR 本机模型文件。')
        os.environ.setdefault('PADDLE_PDX_DISABLE_MODEL_SOURCE_CHECK', '1')
        options.update(vl_rec_model_dir=str(model.resolve()), layout_detection_model_dir=str(layout.resolve()))
    import paddle
    from paddleocr import PaddleOCRVL
    if not paddle.is_compiled_with_cuda() or not paddle.device.cuda.device_count():
        raise RuntimeError('OCR 无法访问 CUDA GPU。')
    return PaddleOCRVL(pipeline_version='v1.6', device='gpu:0', use_layout_detection=True,
                       use_doc_orientation_classify=False, use_doc_unwarping=False, **options)


class RecognitionError(Exception):
    """Message suitable for display to the photo owner."""


def ink_hint(pixels, bbox):
    """Return a colour cue for OCR text only, in the same BGR coordinates as predict()."""
    import numpy as np
    x1, y1, x2, y2 = (max(0, int(n)) for n in bbox)
    region = pixels[y1:y2, x1:x2]
    if not region.size:
        return ''
    # Bound work for large page-sized boxes. Ignore the white paper and faint JPEG noise.
    stride = max(1, max(region.shape[:2]) // 900)
    b, g, r = region[::stride, ::stride].astype(np.int16).transpose(2, 0, 1)
    dark = np.minimum(np.minimum(b, g), r) < 170
    count = np.count_nonzero(dark)
    if count < 12:
        return ''
    red_pixels = dark & (r > g + 42) & (r > b + 38)
    blue_pixels = dark & (b > r + 35) & (b > g + 18)
    # Screen text has opposing red/blue fringes within a few horizontal pixels.
    # Reject only the paired edges, retaining solid ink and isolated red annotations.
    def without_fringes(colour, opposite):
        solid = colour.copy()
        for dx in range(1, 4):
            solid[:, dx:] &= ~opposite[:, :-dx]
            solid[:, :-dx] &= ~opposite[:, dx:]
        return np.count_nonzero(solid) / count

    red = without_fringes(red_pixels, blue_pixels)
    blue = without_fringes(blue_pixels, red_pixels)
    if red >= .63:
        return 'red'
    if red >= .07:
        return 'mixed-red'
    if blue >= .55:
        return 'blue'
    if blue >= .12:
        return 'mixed-blue'
    return ''


class Recognizer:
    def __init__(self, models):
        self.models = models
        self.pipeline = None

    def __call__(self, data):
        import numpy as np
        from PIL import Image, ImageOps
        try:
            with Image.open(BytesIO(data)) as source:
                if source.width * source.height > 65_000_000:
                    raise RecognitionError('图片分辨率过高，请裁出单道题后重新上传。')
                photo = ImageOps.exif_transpose(source)
                photo.thumbnail((4096, 4096))
                if photo.mode in ('RGBA', 'LA') or 'transparency' in photo.info:
                    rgba = photo.convert('RGBA')
                    photo = Image.new('RGB', rgba.size, 'white')
                    photo.paste(rgba, mask=rgba.getchannel('A'))
                pixels = np.ascontiguousarray(np.asarray(photo.convert('RGB'))[:, :, ::-1])
        except (OSError, Image.DecompressionBombError) as exc:
            raise RecognitionError('图片解码失败，请检查原图后重新上传。') from exc
        if self.pipeline is None:
            self.pipeline = create_pipeline(self.models)
        blocks = []
        for page in self.pipeline.predict(pixels):
            for block in page['parsing_res_list']:
                box = [int(value) for value in block.bbox]
                item = {'type': block.label, 'text': block.content or '', 'bbox': box}
                if item['text'] and len(box) == 4:
                    hint = ink_hint(pixels, box)
                    if hint:
                        item['ink'] = hint
                blocks.append(item)
        text = '\n\n'.join(b['text'].strip() for b in blocks if b['text'].strip())
        if not text:
            raise RecognitionError('没有识别到题干文字，请检查清晰度或裁出题目后重传。')
        return {'model': 'PaddleOCR-VL-1.6', 'text': text, 'blocks': blocks,
                'width': pixels.shape[1], 'height': pixels.shape[0],
                'hasFigure': any(b['type'] in {'image', 'chart', 'figure', 'table'} for b in blocks)}
