<div align="center">

<img src="src-tauri/icons/128x128@2x.png" width="96" height="96" alt="DupImg Remover app icon" />

# DupImg Remover

**Find blurry, badly exposed and duplicate photos, and move the rejected ones to the Trash. 100 % on your computer.**

[Download](https://github.com/juniormayhe/DupImage-Remover/releases) · [Report a bug](https://github.com/juniormayhe/DupImage-Remover/issues/new?template=bug_report.yml)

</div>

<p align="center">
  <img src="docs/images/review.webp" width="760" alt="DupImg Remover sorting a shoot into kept, to review and rejected photos" />
</p>

## What it does

Drop a folder of photos (RAW, JPEG, PNG, TIFF, WebP, HEIC; AVIF and SVG on macOS only for now). DupImg Remover:

- flags blurry and shaken photos, closed eyes, bad exposure and duplicates, and keeps the best shot of each burst;
- splits the folder into **Kept**, **To review** and **Rejected**, each with its reason;
- lets you mark a photo **Keep** (never deleted) or **Rejected**, and swap which frame of a burst is kept;
- moves the rejected photos to the **Trash** (macOS) or the **Recycle Bin** (Windows), so you can put them back;
- converts photos to JPEG and shrinks big photos, sending the originals to the Trash;
- exports star ratings and colour labels for Lightroom, Capture One or Bridge, and can copy your selection to a folder;
- searches your photos in plain words ("bride and groom on the stairs").

## Privacy

Everything runs on your computer: the analysis, the AI models and the search. The app talks to no server, has no account, sends no usage statistics, and never uploads a photo.

## Install

Download the installer for your computer from the [releases](https://github.com/juniormayhe/DupImage-Remover/releases):

- **macOS** (Apple Silicon): `DupImg-Remover-macos-arm64.dmg`
- **Windows 10/11** (x64): `DupImg-Remover-windows-x64-setup.exe`

The installers are not signed yet. On macOS, right-click the app and choose **Open** the first time. On Windows, when SmartScreen says "Windows protected your PC", click **More info**, then **Run anyway**.

## Build from source

You need Rust (see `rust-toolchain.toml`), Node 22 and pnpm.

```bash
pnpm install
pnpm models          # downloads the AI models listed in models/manifest.json
pnpm app             # runs the app in development
pnpm tauri build     # builds the installer for this computer
```

Checks: `pnpm typecheck`, `pnpm test` and `cargo test --workspace`.

## Credits

DupImg Remover is a fork of [Pelli Instant](https://github.com/Synapsr/Pelli-Instant) by Synapsr (MIT), without its online services.

It runs [YuNet](https://github.com/opencv/opencv_zoo) (OpenCV Zoo) to find faces, [MediaPipe Face Mesh and Face Blendshapes](https://github.com/google-ai-edge/mediapipe) (Google; Face Mesh converted to ONNX by [PINTO0309](https://github.com/PINTO0309/PINTO_model_zoo)) to read eyes and expressions, [CLIP](https://github.com/openai/CLIP) (OpenAI, ONNX by [Xenova](https://huggingface.co/Xenova)) for similar shots and search, and the [LAION aesthetic predictor](https://github.com/LAION-AI/aesthetic-predictor), all through [ONNX Runtime](https://onnxruntime.ai) and [`ort`](https://ort.pyke.io). The app is built with [Tauri](https://tauri.app), React and [HeroUI](https://heroui.com). See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## License

[MIT](LICENSE) © Synapsr, and the contributors of DupImg Remover.
