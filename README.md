# 初中数学错题本

学生可以把作业里的错题按知识点整理起来，找到同类中考真题，再做一次。教师可以布置练习、针对某一步给出反馈，并在学生订正后对照两次作答。

项目包含网页工作台、Python 本地服务和微信小程序。随仓库提供的 SQLite 题库收录了 **6 套浙江中考数学试卷，共 143 道题**，按 **8 个单元、60 个知识点** 组织。检索时会同时匹配主知识点和关联知识点。

[快速开始](#快速开始) · [班级演示](#班级演示) · [可选功能](#可选功能) · [项目验收说明](验收材料/初中数学AI错题本项目验收说明.docx) · [演示文稿](验收材料/初中数学AI错题本项目验收.pptx)

## 快速开始

在 Windows 上推荐使用 64 位 Python 3.13。班级演示还需要支持 `node:sqlite` 的 Node.js，已在 Node.js 22.20.0 上测试。请将 `python` 和 `node` 加入 PATH。

下载仓库 ZIP 并解压，或在终端运行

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

## 可选功能

| 功能 | 启用方式 |
| --- | --- |
| 照片识别 | 使用支持 CUDA 的显卡，在 `code/.venv-ocr/` 准备 Python 3.13、GPU 版 PaddlePaddle 和 PaddleOCR。将 `PaddleOCR-VL-1.6` 与 `PP-DocLayoutV3` 两个模型目录放入 `code/Server/.ocr-cache/manual/`，再用 Windows 脚本启动。可用[示例作业](code/Server/fixtures/answer-test.png)核对识别结果。 |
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
