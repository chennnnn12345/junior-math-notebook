# 初中数学错题本

学生可以把作业里的错题按知识点整理起来，找到同类中考真题，再做一次。教师可以布置练习、针对某一步给出反馈，并在学生订正后对照两次作答。

项目包含网页工作台、Python 本地服务和微信小程序。随仓库提供的 SQLite 题库收录了 **6 套浙江中考数学试卷，共 143 道题**，按 **8 个单元、60 个知识点** 组织。检索时会同时匹配主知识点和关联知识点。

[快速开始](#快速开始) · [班级演示](#班级演示) · [安装本地 OCR](#安装本地-ocr) · [常见问题](#常见问题) · [其他可选功能](#其他可选功能) · [项目验收说明](验收材料/初中数学AI错题本项目验收说明.docx) · [演示文稿](验收材料/初中数学AI错题本项目验收.pptx)

## 快速开始

**已有 Python 的电脑可以直接体验真题库，无需安装 OCR、申请 API 密钥或部署微信小程序。** 仓库包含题库和示例图片，不含 Python、Node.js、OCR 虚拟环境和模型。按你想体验的功能准备即可。

| 想做什么 | Windows 上需要准备什么 | 如何启动 |
| --- | --- | --- |
| 查真题、看解析 | [Python 3.13 x64](https://www.python.org/downloads/windows/)，只用标准库 | 双击 `打开错题本.cmd` |
| 教师布置任务、学生订正 | 另装支持 `node:sqlite` 的 [Node.js](https://nodejs.org/)，本项目测试版本为 22.20.0 | 双击 `打开班级演示.cmd` |
| 识别作业照片中的文字和公式 | 64 位 Python 3.13、NVIDIA CUDA 显卡和[两个本地模型](#安装本地-ocr) | 安装后重新双击对应的启动文件 |

安装 Python 时选择将 `python.exe` 加入 PATH。安装完成后重新打开终端，执行 `python --version`。班级演示还可以用 `node -e "require('node:sqlite'); console.log('SQLite OK')"` 检查，看到 `SQLite OK` 即可。

点击 [下载 ZIP](https://github.com/chennnnn12345/junior-math-notebook/archive/refs/heads/main.zip) 并完整解压。进入能看到两个 `.cmd` 文件的文件夹，这就是下文的**仓库根目录**。如果已安装 Git，也可以运行

```sh
git clone https://github.com/chennnnn12345/junior-math-notebook.git
cd junior-math-notebook
```

双击 **打开错题本.cmd**，保持服务窗口开启。也可以在仓库根目录运行以下命令，使用 Python 标准库启动基础版。

```sh
python code/Server/server.py --open-browser
```

打开 [本机工作台](http://127.0.0.1:8765/#/relay)，进入 **错题本 → 真题例题**，按知识点筛选“一元一次方程及其应用”，试做 2026 年浙江省卷第 5 题，再展开答案和解析。也可以直接进入 [真题例题](http://127.0.0.1:8765/#/exams)。

真题检索和班级演示都可以离线使用。未配置 OCR 时，启动脚本会提示照片识别已关闭，可以继续使用题库。要停止服务，在对应终端按 `Ctrl+C`。

## 班级演示

双击 **打开班级演示.cmd**，或运行

```sh
python code/Server/server.py --classroom-demo --port 8766 --open-browser
```

浏览器会打开两个页面。请保留两个不同的主机名，让师生可以在同一浏览器中分别登录。

1. 在 [教师端](http://127.0.0.1:8766/#/login) 选择教师，创建班级并复制邀请码。在 [学生端](http://localhost:8766/#/login) 选择学生，填写昵称和邀请码加入班级。
2. 教师发布练习“解方程 `2x + 3 = 11`，写出移项过程”。学生在“我的班级”刷新，尝试提交 `2x = 11 + 3 = 14，x = 7`。
3. 教师在班级看板上发送提示“等式两边同时减去 3，右边还应该加 3 吗？”学生根据反馈改为 `2x = 11 − 3 = 8，x = 4`，再次保存。
4. 教师刷新后点击“查看订正记录”，对照两次作答，再从“报告导出”查看最新结果和打印预览。

![学生在班级任务中查看第一次作答和教师反馈，并修改解题过程](验收材料/班级订正示例.png)

## 安装本地 OCR

以下步骤适用于 **Windows x64 + 常规版 CPython 3.13 + NVIDIA GPU**。项目使用 [PaddleOCR-VL 1.6](https://www.paddleocr.ai/v3.7.0/en/version3.x/pipeline_usage/PaddleOCR-VL.html) 识别文字和公式，使用 PP-DocLayoutV3 定位版面。识别在本机完成，不需要 DeepSeek 密钥。当前 [OCR 代码](code/Server/ocr_engine.py) 使用第一张 CUDA 显卡 `gpu:0`，没有 CPU 回退。

### 1. 检查电脑

在仓库根目录的资源管理器地址栏输入 `powershell` 并按回车。以下命令都在这个窗口中逐段执行，某一步报错时先解决该问题再继续。

```powershell
py -3.13 -c "import sys, struct; print(sys.version, struct.calcsize('P') * 8)"
nvidia-smi
```

- 第一条应显示 Python `3.13.x` 和 `64`。若没有 `py` 命令，确认 `python` 是 64 位 3.13 后，用 `python` 替代 `py -3.13`。
- 第二条应列出 NVIDIA 显卡和驱动。下面使用飞桨 CUDA 12.6 版，请先确认驱动支持该版本，必要时更新 [NVIDIA 驱动](https://www.nvidia.com/Download/index.aspx)。本机实测为 RTX 4060 Laptop 8 GB，显存需求随图片大小变化。
- 建议预留 **15 GB** 可用磁盘空间，包含虚拟环境、pip 缓存、两个模型压缩包和解压文件。两个模型包合计约 2.06 GB。

### 2. 创建独立环境并安装依赖

首次安装时执行以下命令。已有这个虚拟环境时跳过第一行。命令直接使用虚拟环境中的 Python，无需执行激活脚本。

```powershell
py -3.13 -m venv .\code\.venv-ocr
$py = ".\code\.venv-ocr\Scripts\python.exe"
& $py -m pip install --upgrade pip
& $py -m pip install "https://paddle-whl.cdn.bcebos.com/stable/cu126/paddlepaddle-gpu/paddlepaddle_gpu-3.2.2-cp313-cp313-win_amd64.whl" "numpy==2.3.5"
& $py -m pip install "paddleocr[doc-parser]==3.7.0" "paddlex==3.7.2" "numpy==2.3.5"
& $py -m pip check
```

上面使用[飞桨官方 cu126 索引](https://www.paddlepaddle.org.cn/packages/stable/cu126/paddlepaddle-gpu/)里的 Windows x64 安装包。pip 会安装它声明的 CUDA 运行库依赖。不要在同一个环境里再装 CPU 版 `paddlepaddle`。如需核对平台兼容性，参见[飞桨 Windows 安装说明](https://www.paddlepaddle.org.cn/documentation/docs/zh/3.2/install/pip/windows-pip.html)。

看到 `No broken requirements found.` 后，检查 GPU。最后一行应包含 `3.2.2 True`，且设备数至少为 `1`。

```powershell
& .\code\.venv-ocr\Scripts\python.exe -c "import paddle; print(paddle.__version__, paddle.is_compiled_with_cuda(), paddle.device.cuda.device_count())"
```

### 3. 下载并解压两个模型

**自动下载**　复制下面整段到 PowerShell。它将压缩包保存在 `code/Server/.ocr-cache/`，支持中断后重新运行。解压时会去掉压缩包自带的 `_infer` 外层目录。

```powershell
$cache = ".\code\Server\.ocr-cache"
$base = "https://paddle-model-ecology.bj.bcebos.com/paddlex/official_inference_model/paddle3.0.0"
$sizes = @{ "PaddleOCR-VL-1.6" = 1930496000; "PP-DocLayoutV3" = 132014080 }
foreach ($name in @("PaddleOCR-VL-1.6", "PP-DocLayoutV3")) {
    $dest = Join-Path $cache "manual\$name"
    $file = Join-Path $cache "${name}_infer.tar"
    New-Item -ItemType Directory -Force -Path $dest | Out-Null
    if (!(Test-Path -LiteralPath $file) -or (Get-Item -LiteralPath $file).Length -ne $sizes[$name]) {
        curl.exe -fL --retry 3 -C - -o $file "$base/${name}_infer.tar"
        if ($LASTEXITCODE -ne 0) { throw "$name 下载失败，请重试或手动下载" }
    }
    if ((Get-Item -LiteralPath $file).Length -ne $sizes[$name]) { throw "$name 文件大小不符，请检查下载" }
    tar.exe -xf $file -C $dest --strip-components 1
    if ($LASTEXITCODE -ne 0) { throw "$name 解压失败，请检查压缩包" }
}
```

**手动下载**　如果上面的命令失败，用浏览器下载 [PaddleOCR-VL-1.6 压缩包](https://paddle-model-ecology.bj.bcebos.com/paddlex/official_inference_model/paddle3.0.0/PaddleOCR-VL-1.6_infer.tar) 和 [PP-DocLayoutV3 压缩包](https://paddle-model-ecology.bj.bcebos.com/paddlex/official_inference_model/paddle3.0.0/PP-DocLayoutV3_infer.tar)。分别解压，将两个最外层文件夹名称末尾的 `_infer` 去掉，放进 `code/Server/.ocr-cache/manual/`。保留包内全部文件，包括配置和分词器。下面只列出几个用来核对位置的文件。

```text
code/Server/.ocr-cache/manual/
├── PaddleOCR-VL-1.6/
│   ├── config.json
│   ├── inference.yml
│   ├── model.safetensors
│   └── tokenizer.json
└── PP-DocLayoutV3/
    ├── inference.json
    ├── inference.pdiparams
    └── inference.yml
```

### 4. 用示例图片验证

先关闭之前启动的工作台，避免同时加载两份模型。运行[识别测试](code/Server/ocr_smoke.py)，首次加载需要一些时间。

```powershell
& .\code\.venv-ocr\Scripts\python.exe -X utf8 .\code\Server\ocr_smoke.py .\code\Server\fixtures\answer-test.png --models .\code\Server\.ocr-cache\manual --output .\code\Server\.ocr-cache\smoke
Get-Content -Encoding UTF8 .\code\Server\.ocr-cache\smoke\answer-test.md
```

成功时最后会显示 `Parsed 1 image(s) in ... s on GPU.`，并生成 `answer-test.md` 和 `answer-test_res.json`。对照[示例作业](code/Server/fixtures/answer-test.png)，查看是否识别出了 `2x + 3 = 11`、学生写下的 `x = 7` 和批注“移项要变号”。这里要核对的是原作答，识别程序会保留学生的错误答案。

> 本机测试中，Paddle 提示编译时使用的 cuDNN 9.9 与运行时的 9.5 版本不一致。示例图片识别成功，但其他机器仍可能遇到兼容性问题。请以自己的实际识别测试为准。

### 5. 在工作台中使用

重新双击 **打开错题本.cmd**。在“接收手机照片”页点击“选择照片并识别”，选取 `code/Server/fixtures/answer-test.png` 试用。也可以双击 **打开班级演示.cmd**，在学生端使用。第一次上传时服务才会加载模型。

命令行启动时需要同时指定虚拟环境和模型目录。快速开始中的基础命令不会加载模型。

```powershell
& .\code\.venv-ocr\Scripts\python.exe -X utf8 .\code\Server\server.py --ocr-models .\code\Server\.ocr-cache\manual --open-browser
```

## 常见问题

| 现象 | 处理方法 |
| --- | --- |
| 找不到 `python`、`py` 或 `node` | 检查 PATH，重新打开 PowerShell。命令中出现“找不到路径”时，先用 `Get-Location` 确认当前目录包含两个启动文件。 |
| pip 提示 `not a supported wheel` | 检查虚拟环境使用的是常规 CPython 3.13、Windows x64。上面的安装包不适用于 32 位、ARM64 原生 Python 或自由线程版 Python。 |
| 提示 `Photo recognition is disabled` | 检查 `code/.venv-ocr/Lib/site-packages/paddle/` 和上面的模型目录。常见原因是多套了一层 `_infer`。装好后关闭旧服务再双击启动。 |
| 显示 `OCR 无法访问 CUDA GPU`、DLL 加载失败或 cuDNN 版本警告 | 先运行 `nvidia-smi` 和第 2 步的检查，确认未混装 CPU 与 GPU 包。若驱动或运行库不兼容，按飞桨安装说明匹配版本，再运行第 4 步验证实际推理。 |
| 显存不足或识别很慢 | 关闭其他占用显存的程序，一次只启动一个工作台，先裁出一道题再上传。没有可用 CUDA 显卡时仍可体验题库和班级演示。 |
| 照片能识别，但没有 AI 错因分析 | OCR 和在线分析分别配置。班级演示会关闭在线分析，普通模式可按下表配置 DeepSeek。 |

## 其他可选功能

| 功能 | 启用方式 |
| --- | --- |
| 错因分析 | 在启动服务前设置环境变量 `DEEPSEEK_API_KEY`，或在 PowerShell 运行 `powershell.exe -NoProfile -File .\code\start.ps1 -DeepSeek -OpenBrowser` 并按提示输入密钥。班级演示模式关闭在线分析。 |
| 微信小程序 | 用微信开发者工具导入 `code/WechatMiniProgram/`。将项目配置和两个云函数中的 `YOUR_WECHAT_APPID` 替换为自己的 AppID，将 `miniprogram/utils/cloud-account.js` 中的 `YOUR_CLOUDBASE_ENV_ID` 替换为自己的云环境 ID。云端登录还需部署 `mathMiniAccount`、`mathWebAccount` 并配置网关和 `MATH_WEB_BRIDGE_KEY`。 |

启用在线分析会将相关题目和作答文本发送给 DeepSeek。请先移除姓名、学号等个人信息，使用前核对识别结果和分析建议。运行数据默认保存在 `code/DateBase/data/`，班级演示使用其中独立的 `classroom-demo/` 目录。请勿提交学生照片、账号数据或密钥。

## 仓库目录

| 路径 | 内容 |
| --- | --- |
| [code/Wed/](code/Wed/) | 网页工作台，包含错题、复习、真题训练、班级看板与打印功能 |
| [code/Server/](code/Server/) | Python 服务、OCR 与分析、题库导入、班级本地服务和测试 |
| [code/WechatMiniProgram/](code/WechatMiniProgram/) | 微信小程序和云函数 |
| [code/DateBase/](code/DateBase/) | SQLite 题库和[逐题知识点标注](code/DateBase/exam_bank/tags.tsv) |
| [知识点体系/](知识点体系/) | [知识点词表](知识点体系/知识点词表_v0.csv)、[标注规范](知识点体系/知识点标注规范_v0.md)、Excel 模板和生成脚本 |
| [中考试卷/](中考试卷/) | 2023 年杭州、宁波、金华三地试卷及 2024 至 2026 年浙江省卷与解析 |
| [验收材料/](验收材料/) | 项目说明、演示文稿和班级订正截图 |

## 运行测试

在仓库根目录执行

```sh
python -m unittest discover -s code/Server -p "test_*.py"
node --test code/Server/classroom-cloud.test.cjs
```

测试覆盖题库、账号、错题整理、复习和班级交互。云函数测试使用模拟数据，未安装 NumPy 时会跳过笔迹颜色测试。

## 许可与资料来源

项目原创代码采用 [MIT 许可证](LICENSE)。[KaTeX](code/Wed/vendor/katex/LICENSE) 遵循其自带许可证。中考试卷、第三方解析、题图及题库中对应的内容归各自权利人所有，不在项目 MIT 许可范围内。
