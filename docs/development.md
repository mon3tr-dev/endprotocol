# 开发者指南

本文档面向 EndProtocol 贡献者，说明环境要求、构建、CI/CD 与代码规范。

更详细的逐文件功能参考请见 [`docs/reference/`](docs/reference/) 与 [`docs/README.md`](docs/README.md) 的快速定位表。

---

## 1. 环境要求

- **Node.js** 20+（CI 使用 Node 24）
- **pnpm** 10（包管理器，仓库使用 `pnpm-lock.yaml`；`package-lock.json` 已废弃，请勿用它安装）
- **Rust** 最新稳定版
- **Windows** 构建环境（当前发布目标为 `x86_64-pc-windows-msvc`）
- **Android 构建（可选）**：Android Studio / Android SDK + NDK + JDK 21，`rustup target add aarch64-linux-android x86_64-linux-android`；详见 §2.1

> **锁文件规则**：仓库根 `Cargo.toml` 是 cargo workspace 根（`members = ["src-tauri"]`），因此**根目录的 `Cargo.lock` 才是有效锁文件**；`src-tauri/Cargo.lock` 已被移除，不要在子目录重新生成（会与 workspace 锁文件打架、并让构建解析到不同版本的 `tauri` crate）。

> **Tauri 版本一致性**：Tauri CLI 要求 `@tauri-apps/*` 的 NPM 包与对应 Rust crate **同主次版本**。`package.json` 与 `src-tauri/Cargo.toml` 都用 `~` 锁定到当前解析版本（`tauri 2.13.x` / `@tauri-apps/api 2.13.x` 等）；升级时两边一起改，或直接改动 `Cargo.toml` 后让 CI 的 `Sync Tauri NPM packages with Rust crates` 步骤对齐。报错 `Found version mismatched Tauri packages` 即说明两者不同次版本。

---

## 2. 安装与开发

```bash
git clone https://github.com/mon3tr-dev/endprotocol.git
cd endprotocol
pnpm install
```

### 启动开发服务器

```bash
pnpm tauri dev
```

Vite 开发服务器固定使用 `1420` 端口（`strictPort`），HMR 使用 `1421`。

> **`cargo tauri dev` 后开发服务器直接退出？** 完整模式注册了 `tauri-plugin-single-instance`：如果上一次启动的 `target/debug/endprotocol(.exe)` 仍在运行（或已安装的 release 版正在运行），新编译出的 debug 进程会因单实例互斥体立即退出，Tauri CLI 随即将 Vite 一并关闭。`build.beforeDevCommand` 已通过 `scripts/tauri-before-dev.mjs` 自动结束残留的本仓库 debug 主实例（保留 `--silent --launch-game` 驻守实例与 `--ep-plugin-host` 子进程）；若仍有已安装版在运行，脚本会打印 PID 提示先手动退出。

### 构建

```bash
pnpm tauri build
```

产物位于 `src-tauri/target/release/`，安装包为 NSIS `.exe`（同时生成 updater 签名产物）。

> **示例插件不参与打包**：`examples/plugins/` 只存在于仓库中，不会进入 `dist/` 或 Tauri bundle。`pnpm build` 末尾执行 `scripts/verify-package-content.mjs` 检查前端产物与 `tauri.conf.json` 的打包配置，发现示例插件相关路径或 `plugin.json` 会直接失败。示例插件可通过插件页「从文件夹安装」手动安装体验。

> 版本号由 CI 从 Git 标签注入 `package.json` 与 `src-tauri/tauri.conf.json`，本地构建的版本号无实际意义。项目版本代号（codename）另存于 `package.json` 的 `codename` 字段（当前 `wafarin`），CI 只改写 `version`、不会覆盖代号；前端经 `vite.config.ts` 的 `__APP_CODENAME__` 与 `src/utils/appInfoService.ts` 的 `APP_CODENAME` 读取。

### 2.1 Android 构建（移动端）

Android 适配已就绪（代码级），构建 APK 需要 Android 工具链：

```bash
# 一次性：JDK 21（AGP 9 的 daemon 要求见下方“JDK 版本”）
#   ANDROID_HOME=%LOCALAPPDATA%\Android\Sdk
#   NDK_HOME=%ANDROID_HOME%\ndk\<version>
rustup target add aarch64-linux-android
rustup target add x86_64-linux-android   # 模拟器几乎都是 x86_64，不装则模拟器跑不起来

# 生成 Android 工程（gen/android 目前不在仓库中，由该命令首次生成；已存在则跳过）
pnpm tauri android init

# 开发（设备连接 USB 调试或启动模拟器后）
pnpm tauri android dev

# 构建
pnpm tauri android build          # debug APK
pnpm tauri android build --apk    # release APK（签名需在 gen/android 配置签名信息）

# 装到已连设备（推荐：自动处理 versionCode 与数据保留，见下方「重装不丢数据」）
pnpm android:install
```

#### 重装不丢数据（`pnpm android:install`）

> ⚠️ **不要直接 `adb uninstall` 再装本地包。** `uninstall` 会整个删掉
> `/data/data/<包名>`，账户、仪表盘标签页、卡片布局全部随之消失。

本地 debug 包无法直接覆盖已安装的 release 包，原因有**两个且彼此独立**：

| 阻塞点 | 本地 debug 包 | 已安装 release 包 | Android 的反应 |
| --- | --- | --- | --- |
| `versionCode` | 1000（`version` 恒为 0.1.0） | 1007（由 tag `v0.1.7-pre4` 推导） | `INSTALL_FAILED_VERSION_DOWNGRADE` |
| 签名证书 | Android Debug（`CN=Android Debug`） | 项目 keystore（`CN=mon3tr`） | 签名不一致，**无任何参数可绕过** |

`versionCode` 的推导规则是 `major*1e6 + minor*1e3 + patch`；本地 `package.json`
始终是 0.1.0（CI 才会按 tag 重写），所以本地包永远低于线上包。

`scripts/android-build-install.mjs` 把这两半都接管了：

1. 按可达的 git tag 算出本地应使用的高位 `versionCode`（`最高 tag + 1_000_000`），
   并在每次构建时确保高于设备当前已装版本 → 不再触发降级判定。
   **注意它通过 `tauri --config` 叠加注入，不改 `tauri.conf.json`**：把
   `bundle.android.versionCode` 写进仓库配置会污染所有后续 release 包。
2. 签名边界无法就地跨越，因此在卸载前用 `run-as` 把私有配置打包备份，
   装完立刻还原。release 包不可 `run-as`，脚本会明确拒绝而不是静默清空数据。

> ⚠️ **重装会丢凭据（Android Keystore 存不进 tar 包）。**
> 机密字段（`cred` / `token` / `hytoken`）由 `SecretStore` 保存。Android 上
> `keyring` 后端可用，所以密钥与密文都在 **Android Keystore**（系统服务，按
> 包名 + 签名绑定），`run-as` 只能读到应用私有目录，**碰不到它**。
> 于是卸载重装后：`app_config.json` 里的账户元数据与角色列表回来了，但凭据
> 读不出来 —— `get_skland_accounts` 仍能列出账户，`get_accounts` **静默返回
> 空数组**、展开账户报 `Skland cred was not found`，用户看到的是「账户全没了」。
>
> 这是当前的已知边界，脚本无法自动救回。**遇到这种情况，在应用里对该账户
> 重新登录一次即可恢复**（角色绑定还在，不需要重绑）。要彻底避免，只能改成
> 以 release 签名就地覆盖安装（同签名时 `adb install -r` 不卸载，Keystore 记录
> 保留）。

```bash
pnpm android:install                       # 构建 + 备份 + 安装 + 还原
pnpm android:install --target aarch64      # 指定 ABI（默认 x86_64，模拟器用）
node scripts/android-build-install.mjs --dry-run                   # 只看会做什么
node scripts/android-build-install.mjs --install-only path/to.apk  # 跳过构建
```

脚本自带 `adb` / `aapt2` 发现逻辑（`ANDROID_HOME` → 常见安装路径 → PATH），
并会优先选用 Android SDK 自带的 JDK 21，避免 Gradle 联网下载 toolchain 失败。

# 发布用的按 ABI 拆分 release 包（与 CI 一致，见 §7.1）
# CARGO_PROFILE_RELEASE_STRIP=symbols 必须带上，否则原生库带着调试符号（arm64 ~100 MB）
CARGO_PROFILE_RELEASE_STRIP=symbols \
  pnpm tauri android build --ci --apk --split-per-abi --target aarch64 x86_64
```

#### 启动图标：`android init` 生成的是模板占位图，必须覆盖

`pnpm tauri android init` 会用 CLI 内置模板填充 `gen/android/app/src/main/res/`，
其中 `mipmap-*/ic_launcher*.png` 是 Tauri 的占位图形（蓝黄相扣的「8」），而且
**模板里没有 `mipmap-anydpi-v26/ic_launcher.xml`**——也就是说生成出来的工程连自适应
图标都没有。仓库里的 `src-tauri/icons/android/` 才是本项目的启动图标，但它不会被
自动复制进去。

因此 `init`（或重新 `init`）之后、打包之前，必须把仓库图标覆盖进生成工程：

```bash
RES=src-tauri/gen/android/app/src/main/res
rm -rf "$RES"/mipmap-* \
       "$RES"/values/ic_launcher_background.xml \
       "$RES"/drawable/ic_launcher_background.xml \
       "$RES"/drawable-v24/ic_launcher_foreground.xml
cp -R src-tauri/icons/android/. "$RES"/
```

CI（`.github/workflows/release.yml` 的 *Install project launcher icons*）执行同样的步骤，
并在打包后用 `aapt2 dump badging` 断言 `application-icon-640` 指向
`res/mipmap-anydpi-v26/ic_launcher.xml`，防止再次发出带模板图标的 APK。

> **不要**用 `pnpm tauri icon` 重新生成 Android 图标：它会把画布直接铺满 108dp 的
> 前景层，而自适应图标只保证中央 66dp 可见，链条图形的四角会被启动器裁掉。
> `src-tauri/icons/android/mipmap-*/ic_launcher_foreground.png` 已按 66dp 安全区缩放过，
> 需要从 `src-tauri/icons/icon.png` 重做时运行 `node scripts/regen-android-launcher-foreground.mjs`
> （脚本会实测图形半径并反解缩放比例，输出会逐档报告是否落在安全区内）。

#### 必须用 `pnpm tauri`，不要用 `cargo tauri`

`src-tauri/gen/android/buildSrc/.../BuildTask.kt` 由 Gradle 调用 `node tauri android android-studio-script`，
最终解析到**仓库 `node_modules` 里的 `@tauri-apps/cli`**，而不是 PATH 上的 `cargo-tauri`。
两者版本不一致时会以极误导的方式失败：

```
Execution failed for task ':app:rustBuildX86_64Debug' (registered by plugin 'rust').
> A problem occurred starting process 'command 'node.bat''
```

`node.bat` 只是 `BuildTask` 依次尝试 `node`/`node.exe`/`node.cmd`/`node.bat` 的**最后一个**兜底，
真实错误被吞掉了。手动复现才能看到原因（在 `src-tauri/` 下执行）：

```
failed to read gen/android/.tauri/cli-options-server.json;
the `tauri android dev` or `tauri android build` command must be running
```

该文件由 CLI 2.12+ 的 `android dev` 在构建期间写出，`cargo tauri` 2.11 不写它。
所以**始终用 `pnpm tauri android dev`**（与 `package.json` 的 `~2.13.1` 对齐）。

Gradle 侧执行的 `node tauri` 以 `src-tauri/` 为工作目录，Node 会把第一个非选项参数当作
**脚本路径**（按 `.js/.cjs/.mjs` 探测），而不是从 `NODE_PATH` 找包。仓库里的
`src-tauri/tauri.js` 就是为此存在的垫片：它用动态 `import()` 把调用转发到
`node_modules/@tauri-apps/cli/tauri.js`。**不要删除**——缺少它时即使主命令用的是
`pnpm tauri`，Gradle 也会报上面那个 `node.bat` 失败。

#### JDK 版本

`gen/android/gradle/gradle-daemon-jvm.properties` 里 `toolchainVersion=25`，
Gradle 会强制用 JDK 25 起 daemon，本机没有就往 GitHub 下载（国内常连不上）：

```
Unable to download toolchain matching the requirements ({languageVersion=25 ...})
Caused by: Connect to github.com:443 failed: Connection timed out
```

本机已有 JDK 21 时，把该文件改成 `toolchainVersion=21` 即可（`gen/android` 是生成目录、不入库，
改动只影响本地）。注意这是 **daemon 的 JDK**，与 `JAVA_HOME` 不是同一件事——只设 `JAVA_HOME` 不会生效。

```powershell
$env:JAVA_HOME="C:\Program Files\Android\openjdk\jdk-21.0.8"
$env:ANDROID_HOME="$env:LOCALAPPDATA\Android\Sdk"
$env:NDK_HOME="$env:ANDROID_HOME\ndk\30.0.16248370"
```

**Android 与桌面的行为差异（适配要点）**：

| 项 | 桌面 | Android |
| --- | --- | --- |
| 主窗口 | `lib.rs:create_full_windows` 动态创建（含托盘面板） | `tauri.android.conf.json` 的 `app.windows` 静态创建 |
| 启动器（游戏下载/启动/切服） | 可用 | **禁用**：`stores/launcherMode.ts` 在非 Windows 强制 data 模式，游戏页 UI 不渲染 |
| 托盘 / 托盘面板 | 可用 | 无系统托盘：`tray::setup_tray` no-op，`is_tray_available()` 恒 false，设置页隐藏相关项 |
| 自更新 | updater 插件 | Android 按稳定/预览通道检查 GitHub Release **或镜像清单**的拆分 APK（按本机 ABI 选择，`get_android_abi`）；下载到应用私有缓存后打开系统安装器，由用户确认安装。iOS 不支持 |
| 应用数据目录 | `%LOCALAPPDATA%\cn.msk-network.endprotocol`（`dirs`） | `{getDataDir()}`（Tauri 路径解析器 → `utils::paths` 覆盖值，setup 最早注入；实测落在 `/data/user/0/<pkg>/`） |
| 日志初始化时机 | `run()` 早期 | setup 注入数据目录之后（目录在此之前不可写） |
| 机密存储 | OS 凭据库（Windows Credential Manager 等） | Android Keystore（keyring 4.2）；不可用时自动降级 AES-GCM 文件（`secrets.enc`） |
| in-app browser（子 Webview） | 可用 | 不支持（多 Webview 为桌面特性）；游戏页本身已禁用，无暴露面 |
| 标签页快照 / 屏幕取色 | Windows（PrintWindow / GDI） | 后端返回明确错误，前端已按平台隐藏 |
| 窗口控制按钮 / 拖拽区 | 标题栏渲染 | 隐藏（系统状态栏管理生命周期）；标题栏让出顶部安全区（`--safe-area-top`） |
| **系统栏 inset（状态栏 / 手势条）** | `env(safe-area-inset-*)` 直接可用 | **`env()` 恒为 0** —— wry 的 Android WebView 从不把系统栏 inset 告诉页面（wry 0.57 无 safe-area 通路，`WryActivity` 也从不调用 `setDecorFitsSystemWindows(false)`）。Android 15+ 强制 edge-to-edge，WebView 排在状态栏之下，于是 `env()` 报 0 **而状态栏就压在页面上**。改由 `tauri-plugin-safe-area` 读原生 inset，前端写入 `--safe-area-*`（见下方说明） |
| TLS | reqwest `native-tls`（SChannel） | reqwest 默认 rustls，但**必须显式改用内置根证书**（见下方说明）：reqwest 0.13 的 rustls 后端固定依赖 `rustls-platform-verifier`，该 crate 在 Android 上要求注入 Kotlin 组件并显式初始化，否则首次 HTTPS 握手会在 tokio worker 里 panic |

**桌面专属依赖**集中在 `src-tauri/Cargo.toml` 的 `[target.'cfg(not(any(target_os = "android", target_os = "ios")))'.dependencies]`：`tauri`（tray-icon + unstable feature）、`tauri-plugin-single-instance`、`tauri-plugin-updater`、`rfd`、reqwest `native-tls`。移动端不编译这些 crate，对应命令在 `commands/` 内提供返回明确错误的 stub。

#### Android 系统栏 inset：`env()` 不可用，必须走原生插件

**现象**：Android 15（API 35）起，应用 targetSdk ≥ 35 被**强制 edge-to-edge** —— WebView 被排到状态栏/手势条**之下**。按 web 标准，页面该用 `env(safe-area-inset-*)` 让开；但 **wry 的 Android WebView 从不把系统栏 inset 告诉页面**（wry 0.57 完全没有 safe-area 通路，`WryActivity` 也从不调用 `setDecorFitsSystemWindows(false)`）。

实测（Pixel 7 模拟器，Android 16，1080×2400@420dpi）：

```
env(safe-area-inset-top)  → 0px     ← 错的
系统状态栏实际高度          → 74 物理 px = 28.19 CSS px
```

于是**任何依赖 `env()` 让开状态栏的布局，在 Android 上等于完全没让** —— 标题栏的按钮被状态栏压住、底部导航被手势条压住。JS 侧也拿不到：`screen.height` / `innerHeight` / `visualViewport` 在 edge-to-edge 下都是全屏值（视口就是全屏，inset 属于系统 UI 而非视口）。

**处理方式**：`src-tauri/plugins/safe-area`（本地插件，Rust + Kotlin）读 `WindowInsetsCompat`，把 inset 以 **CSS px**（物理 px ÷ displayDensity）返回；前端 `src/utils/safeArea.ts` 在启动时调一次，写入 `--safe-area-top` / `--safe-area-bottom` / `--safe-area-left` / `--safe-area-right`。

- globals.css 里这四个变量的默认值仍是 `env(...)` —— iOS/桌面走的是标准路径，行为不变。
- 前端**只写大于 0 的值**，平台报 0 时保留 `env()` 的默认值。
- 非 Android 平台插件返回全 0（且 Rust 侧只在 `cfg(target_os = "android")` 编译 Kotlin 部分），前端也不会发起请求（`isAndroidApp()` 门控）。

**插件权限的坑（曾让本插件与 `apk-installer` 都调不通）**：`permissions/default.toml` 里必须写 **`[default]` 段**，不能写 `[[set]]`。

- Tauri 解析 `<plugin>:default` 时走的是 manifest 的 `default_permission` 字段（见 `tauri-utils` 的 `acl/resolved.rs` → `get_permissions`），`[[set]]` 名为 "default" 的集合**永远不会被查到** —— capability 于是解析出一个空权限列表，调用时报 `not allowed`。
- 同时**不要**手写 `[[permission]] identifier = "allow-<command>"`：它会**遮蔽** `tauri-plugin` 构建脚本自动生成的那条（`permissions/autogenerated/commands/`），生成的 manifest 条目 `commands.allow` 变空，效果同样是不允许。
- 正确写法：只写 `[default]` 段并引用自动生成的 `allow-<command>`：

```toml
[default]
description = "..."
permissions = ["allow-get-safe-area-insets"]
```

#### Android TLS：必须绕开 rustls-platform-verifier

reqwest 0.13 的 rustls 后端（`rustls` feature）**无条件**依赖 `rustls-platform-verifier`，而它在 Android 上要求：

1. 在 Android 工程里注入它提供的 Kotlin 组件；
2. 在 JVM 侧调用 `rustls_platform_verifier::android::init_with_env / init_with_refs` 完成初始化。

否则**首次 HTTPS 握手就会在 tokio worker 线程 panic**（`Expect rustls-platform-verifier to be initialized`），表现为「应用能起来、一联网就崩」。

本项目的处理方式：`utils/http_client.rs` 的 `client_builder()` 在 Android 上用内置 Mozilla 根证书（`webpki-roots`）显式构造 `rustls::ClientConfig`，通过 `use_preconfigured_tls` 交给 reqwest，完全绕开平台校验器。所有 HTTP 客户端必须经由 `http_client::client_builder()` / `create_client()` / `default_client()` 创建，**不要**直接 `reqwest::Client::new()` / `Client::builder()`（那会退回默认 TLS 并在 Android 上 panic）。

对应的 Android 专属依赖（只在 `cfg(target_os = "android")` 段）：

```toml
[target.'cfg(target_os = "android")'.dependencies]
rustls = "0.23"
webpki-roots = "1.0"
```

#### 实测记录（模拟器）

- 环境：SDK `%LOCALAPPDATA%\Android\Sdk`、NDK r30（`30.0.16248370`）、JDK 21（`C:\Program Files\Android\openjdk\jdk-21.0.8`，需临时加入 PATH）、AVD `api36`（`system-images;android-36.1;google_apis;x86_64`，Pixle 7 1080×2400@420，4 核 / 4 GB）。
- 模拟器建议用 **`-no-window`（无窗口）** 运行：窗口模式在部分多显示器/缩放环境下会飞到屏幕外且难以纠正；无窗口时用 `adb exec-out screencap -p` / `adb shell screencap` 截图验证界面。
- 首次 `tauri android init` **必须加 `--ci`**，否则会卡在交互提问（App 名称等）而看起来像挂死。
- Gradle 发行版（`gradle-9.6.1-bin.zip`，约 134 MB）从 `services.gradle.org` 直连可能被拒（`Connection refused`）。可先下载到 `~/.gradle/wrapper/dists/gradle-9.6.1-bin/<hash>/gradle-9.6.1-bin.zip`；国内可走 `https://mirrors.cloud.tencent.com/gradle/gradle-9.6.1-bin.zip`。
- **不要直接运行 `gen/android/gradlew.bat`**：Gradle 的 rust 任务会回调 `pnpm tauri android android-studio-script`，需要 CLI 正在运行时生成的 `.tauri/cli-options-server.json`，否则报 `failed to read ... cli-options-server.json`。构建必须由 `pnpm tauri android build` / `dev` 驱动。
- 只装 `aarch64` 目标无法在 x86_64 模拟器上运行；需 `rustup target add x86_64-linux-android`（`tauri android init` 会安装全部四个目标）。

验证通过的路径：`cargo check --target x86_64-linux-android` → `pnpm tauri android build --debug --apk --target x86_64` → `adb install -r` → 启动后日志出现 `Logger initialized successfully`、数据目录/密钥/日志文件正确落盘、扫码登录可正常拉到二维码并轮询 `https://as.hypergryph.com/general/v1/scan_status`（证明 HTTPS 链路可用）。

---

## 3. 技术栈

### 前端

| 技术 | 版本 | 用途 |
| --- | --- | --- |
| React | 19.x | UI 框架 |
| TypeScript | 7.0.x（native tsgo） | 类型系统 |
| Vite | 8.x（Rolldown） | 构建工具（双入口） |
| Tailwind CSS | 4.3.x | 样式框架 |
| aura-glass | 3.5.x | 玻璃拟态组件库 |
| React Router | 7.18.x | 路由 |
| i18next / react-i18next | 27.x / 18.x | 国际化 |
| ECharts | 6.1.x | 抽卡统计图表 |
| dnd-kit | 6.x / 9.x / 10.x | 卡片拖拽排序 |
| morphicons / lucide | 2.0.x / 1.70.x | 图标 |
| qrcode | 1.5.x | 扫码登录二维码生成 |
| tailwind-variants / clsx | 4.0.x / 2.1.x | 类名工具 |
| uuid | 14.x | 卡片实例 ID |

### 后端

| 技术 | 版本 | 用途 |
| --- | --- | --- |
| Tauri | 2.13.x | 应用框架（桌面启用 `tray-icon` + `unstable`，移动端无 feature） |
| Rust | edition 2021 | 后端语言 |
| reqwest | 0.13 | HTTP 客户端（`query`/`stream`/`socks`；桌面加 `native-tls`，移动端走默认 rustls） |
| tokio | 1.x | 异步运行时 |
| serde / serde_json | 1.x | 序列化 |
| windows-sys | 0.101 | Win32 API（GDI 截屏、窗口、Shell，仅 Windows 目标） |
| rfd | 0.18 | 原生文件 / 目录选择框（仅桌面目标）；`default-features = false, features = ["gtk3"]`——Linux 上 rfd 要求恰好一个后端，而 `tauri-plugin-dialog` 默认启用 `gtk3`，不能再用 rfd 默认的 `xdg-portal`（否则 build.rs panic，CI Linux job 全红） |
| keyring | 4.2 | OS 凭据库（Windows Credential Manager / macOS Keychain / Secret Service / Android Keystore） |
| walkdir | 3.x | 安装目录文件扫描（部分传递依赖仍解析到 2.5.x，属正常） |
| zip | 9.x | 游戏补丁包解压（`aes-crypto` + `deflate-flate2`） |
| sysinfo | 0.40 | 系统资源采集 |
| rand | 0.10 | 随机数（与 rsa 0.10 共用 rand_core 0.10） |

### 加密与校验

| 用途 | 算法 |
| --- | --- |
| 森空岛请求签名 | HMAC-SHA256 → MD5（密钥派生自 `x-signature-key`） |
| 设备指纹 (dId) | RSA + AES-128-CBC / 3DES |
| 鹰角启动器清单解密 | AES-256-CBC（`hg_crypto`） |
| 文件完整性 | MD5、SHA-256 |
| 其他 | Gzip (flate2)、Base64、Hex |

> 注：RustCrypto 栈已统一到 digest 0.11 / cipher 0.5 / rand_core 0.10（aes 0.9、cbc/ecb 0.2、des 0.9、hmac 0.13、sha2/md-5 0.11、rsa 0.10）。
> rsa 0.10 的 PKCS#1 v1.5 加密改为 `rsa::PublicKey::pkcs1v15_encrypt(plaintext)`：
> `pkcs1v15` 不是默认 feature，`src-tauri/Cargo.toml` 必须写 `rsa = { version = "0.10", features = ["pkcs1v15"] }`；
> 旧版的 `Pkcs1v15Encrypt` / `RsaPublicKey` / `rsa::rand_core::OsRng` 均已移除，默认 `getrandom` feature 下方法内部直接使用系统熵源，无需自备 RNG。

### Tauri 插件

- 全平台：`tauri-plugin-process`、`tauri-plugin-opener`、`tauri-plugin-fs`
- 仅桌面（`cfg(not(any(target_os = "android", target_os = "ios")))`）：`tauri-plugin-updater`、`tauri-plugin-single-instance`

---

## 4. 项目结构

```
endprotocol/
├── src/                                  # React 前端
│   ├── pages/                            # 页面
│   ├── components/
│   │   ├── cards/                        # 卡片系统
│   │   ├── ui/glass/                     # 自建 Glass 组件（21 个）
│   │   └── ui/                           # 通用 UI
│   ├── lib/                              # 服务层（launcherService、accountService 等）
│   ├── stores/                           # 轻量 store
│   ├── hooks/                            # 自定义 Hook
│   ├── layouts/                          # 应用外壳
│   ├── locales/{en,zh}/translation.json  # 全局翻译
│   ├── types/                            # 类型定义
│   ├── styles/globals.css                # 全局样式与玻璃主题
│   ├── App.tsx                           # 路由与启动检查
│   ├── main.tsx                          # 入口
│   ├── provider.tsx                      # 错误边界与全局宿主
│   ├── i18n.ts                           # i18next 初始化
│   └── tray-panel.tsx                    # 托盘面板入口（第二入口）
├── src-tauri/                            # Rust 后端
│   ├── src/
│   │   ├── commands/                     # Tauri 命令层
│   │   ├── services/                     # 业务服务层
│   │   ├── models/                       # 数据模型
│   │   ├── utils/                        # 工具类（加密、HTTP、日志、路径等）
│   │   ├── tray.rs                       # 托盘图标与面板窗口
│   │   ├── lib.rs                        # 插件注册、状态托管、启动任务
│   │   └── main.rs
│   ├── capabilities/                     # 权限配置
│   ├── icons/                            # 应用图标（含 icons/android 的启动器图标）
│   ├── tauri.conf.json                   # 窗口、打包、更新配置（桌面主配置，app.windows 为空）
│   ├── tauri.android.conf.json           # Android 平台覆盖配置（静态声明 main 窗口）
│   └── Cargo.toml
├── docs/                                 # 开发文档
├── public/assets/icons/                  # 游戏数据图标
├── .github/
│   ├── workflows/                        # CI/CD（清单见 §7.3）
│   │   ├── ci.yml                        # 类型检查、构建、clippy、测试、覆盖率
│   │   ├── release.yml                   # 自动构建与发布（§7）
│   │   ├── codeql.yml                    # 静态安全分析
│   │   ├── dependency-review.yml         # PR 依赖变更审查
│   │   ├── dependabot-auto-merge.yml     # 依赖 PR 自动合并
│   │   ├── pr-checks.yml                 # PR 标题、自动标签、体积提示
│   │   ├── stale.yml                     # 过期 issue/PR 处理
│   │   ├── lock-threads.yml              # 锁定已归档讨论
│   │   └── cleanup-branches.yml          # 清理已合并分支
│   ├── dependabot.yml                    # 依赖更新配置
│   └── labeler.yml                       # PR 自动标签规则
├── renovate.json                         # Rust/cargo 依赖自动更新（Renovate）
├── index.html                            # 主窗口入口
├── tray-panel.html                       # 托盘面板入口
└── vite.config.ts
```

---

## 5. 代码规范

- **前端日志**：使用 `src/utils/logger.ts`，禁止裸露 `console.log`
- **用户可见文本**：使用 i18next (`src/locales/`)，禁止硬编码字符串
- **前端→后端调用**：在 `src/utils/*Service.ts` 中封装 `invoke`，包含类型与显式失败返回
- **后端错误**：使用 `Result<T, AppError>` (`src-tauri/src/utils/error.rs`)；I/O 操作使用 async；使用 `tracing`/`log_*` 记录日志
- **样式**：Tailwind + `src/components/ui/glass` 玻璃组件
- **图标**：禁止在应用 UI、元数据或示例中使用 emoji；使用 `lucide`/`morphicons` 或现有 SVG 图标组件；持久化图标标识符而非 emoji 字符
- **状态/配置**：后端使用 `ConfigService` (`app_config.json`，点分键)，禁止 ad-hoc 文件写入
- **禁止读取或修改**：`dist/`、`target/`、`node_modules/`、`src-tauri/gen/`（生成文件）

---

## 6. 验证

仓库未配置 lint 或测试脚本。使用以下命令检查（CI 里跑的就是这些，见 §7.3.1）：

```bash
npx tsc --noEmit   # TypeScript 7 全量类型检查（零错误为通过）
npm run build      # vite build（Rolldown 打包，出现 Circular chunk: 视为失败）
npm run dev        # vite dev server
cargo check        # 在 src-tauri/ 目录下运行（已有警告属预期）
cargo test --workspace --lib --bins --tests   # 在仓库根目录运行；lib 275 passed / 5 ignored
cargo clippy --workspace --all-targets -- -D clippy::correctness -D clippy::suspicious   # 硬门禁口径
```

`cargo test` 建议在**仓库根目录**跑并带 `--workspace`：workspace 里有三个成员
（`endprotocol`、`tauri-plugin-apk-installer`、`tauri-plugin-safe-area`），在 `src-tauri/`
下直接 `cargo test` 会漏掉两个插件 crate。集成测试 `secret_storage` 在 Linux 上需要
Secret Service，本机（Windows）能跑、CI 的 Linux runner 上被排除。

### ⚠️ `tauri dev` 窗口长时间空白？检查 `server.watch.ignored`

Vite 8 的文件监听器是 Rust 实现、**启动即递归建树**。本仓库根目录下的 `target/`（Rust
workspace 构建目录）在本机有 35 GB / 5.6 万个文件，若不排除，首个模块请求会被阻塞数十秒
（实测冷启动 `/src/main.tsx` 耗时 **46 秒**）。症状是 `tauri dev` 起来后窗口长时间只有启动
splash、DevTools 控制台没有任何输出，看起来像"窗口没有内容"。

`vite.config.ts` 的 `server.watch.ignored` 必须包含 `**/target/**`、`**/dist/**`、
`**/dist-linux/**`（以及 `**/src-tauri/**`）；加上后同一测量降到 **0.13 秒**。新增产物目录时
记得同步加入。

---

## 7. CI/CD

一共 9 个 workflow。本节先讲发布链路（`.github/workflows/release.yml`），其余 8 个在 §7.3 集中说明。

**发布流水线**在推送 `v*` 标签时触发：

1. **校验 tag 形状**：必须是 `v<major>.<minor>.<patch>` 或带 `-<prerelease>` 后缀，否则中止（channel 判定完全依赖这个后缀）
2. **同步版本号与读取代号**：去掉标签的 `v` 前缀，写入 `package.json` 与 `src-tauri/tauri.conf.json`；再从 `package.json` 的 `codename` 读取项目版本代号（当前 `wafarin`），组装 Release 标题 `Release v<version> 「<codename>」`（无代号时退回 `Release v<version>`）
3. **生成更新日志**：按 Conventional Commits 分类，写入 `CHANGELOG.md`
4. **构建**：Linux x64（ubuntu-24.04）与 Android 签名 release APK（按 ABI 拆分）并行构建；Android 完成后 Windows x64 构建 NSIS 并发布草稿
5. **生成更新清单**：将桌面 updater 包与 minisign 签名汇总到 Release 的 `latest.json`；Android APK 同理不进 `platforms`（APK 无 minisign 签名，混入会破坏桌面端 manifest 解析），改为顶层 `android` 字段携带各 ABI 条目，见下方 §7.1
6. **发布**：先创建草稿 Release，上传桌面与 Android 资产，再将其公开并标记是否为预发布

Android job 使用 `android-actions/setup-android@v4` 并显式指定 `packages: 'platform-tools'`：v3 及更早版本的默认包列表包含已被 Google 下架的 `tools` 包，会让 `sdkmanager` 以退出码 1 失败（android-actions/setup-android#537），platform-tools、platforms、build-tools 与 NDK 均由后续步骤按需安装。

Android job 需要配置以下 GitHub Actions Secrets：`ANDROID_KEY_BASE64`（发布 keystore 的单行 Base64）、`ANDROID_KEY_ALIAS`、`ANDROID_KEY_PASSWORD`（Tauri 模板将其用于 keystore 和 key 密码）。该密钥必须与已发布/已安装版本的签名证书一致；如果尚无 Android 发布签名，可生成一次并长期安全保存，不能每次构建更换。工作流在临时生成的 `src-tauri/gen/android/keystore.properties` 中引用 keystore，不要提交 keystore 或该 properties 文件。缺少任一 Secret 时 Android job 会失败，Release 不会发布。

需配置的 Secrets：`TAURI_SIGNING_PRIVATE_KEY` 与 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`（`GITHUB_TOKEN` 由 Actions 自动提供）。

### 7.0 Linux 构建机必须是 ubuntu-24.04

Linux job 跑在 `ubuntu-24.04` 上，这是**硬性要求**，不能改回 `ubuntu-22.04`。

桌面 OCR 子系统（`src-tauri/src/ocr/`）依赖 `ort` → `ort-sys`，`ort-sys` 会下载并**静态链接** pyke 预编译的 ONNX Runtime（`libonnxruntime.a`）。这份静态库的符号需求决定了构建机的 glibc / libstdc++ 下限：

| 符号 | 引入版本 | 含义 |
| --- | --- | --- |
| `__isoc23_strtol` / `__isoc23_strtoll` / `__isoc23_strtoull` | glibc ≥ 2.38 | C23 的 `strtol` 系列新名字 |
| `std::__cxx11::basic_string<…>::_M_replace_cold` | libstdc++ ≥ 13（GCC 13） | `std::string` 内部冷路径拆分 |
| `std::__cxx11::basic_string<…>::_M_replace_cold`（wchar_t） | libstdc++ ≥ 13 | 同上，宽字符版本 |

对照表：

| 构建机 | glibc | libstdc++ | 能否链接 ONNX Runtime 1.31 |
| --- | --- | --- | --- |
| `ubuntu-22.04` | 2.35 | 12 | ❌ `undefined symbol: __isoc23_strtoull` |
| `ubuntu-24.04` | 2.39 | 14 | ✅ |

`ubuntu-22.04` 上的失败长这样（`rust-lld` 阶段，整个 job 挂掉）：

```
rust-lld: error: undefined symbol: __isoc23_strtoull
rust-lld: error: undefined symbol: std::__cxx11::basic_string<char, …>::_M_replace_cold(char*, …)
```

这是**上游二进制的问题，不是本仓库的代码问题**：pyke 官方明确说明其预编译包需要 glibc ≥ 2.35 且 libstdc++ ≥ 12，并建议"需要更老的发行版就自己从源码编译 ONNX Runtime"。ORT ≥ 1.23 已经带上了 `__isoc23_*`，ORT ≥ 1.28 又加上了 `_M_replace_cold`，所以任何 `ort` ≥ 2.0.0-rc.13 的版本都无法在 `ubuntu-22.04` 上链接。

若将来确实要恢复更低的 glibc 下限，只有两条路：把 `ort` 降到 `2.0.0-rc.10`（对应 ONNX Runtime 1.22.0，`__isoc23_*` 与 `_M_replace_cold` 都没有），或按 pyke 文档从源码自编译 ONNX Runtime 并用 `ORT_LIB_PATH` 指定。两者都要重新评估 API 兼容性与维护成本。

> 注意：Linux job 失败会**连带**打挂 "Build and Publish Release"——发布 job 在找不到 Linux bundle 时会抛 `No distributable bundles found for x86_64-unknown-linux-gnu`。所以看到发布 job 报这个错，要回头看 Linux job 的真实报错。

`ubuntu-24.04` 上有两处依赖名变化需要注意：`libfuse2` 在 24.04 改名为 `libfuse2t64`（AppImage 的 linuxdeploy 运行时依赖），`mksquashfs` 需要显式安装 `squashfs-tools`。Tauri bundler 已经为 `linuxdeploy` 设置了 `APPIMAGE_EXTRACT_AND_RUN=1`，因此 runner 不需要 FUSE 设备。

### 7.1 Android 打包：按 ABI 拆分 + release 体积优化

构建命令是 `pnpm tauri android build --ci --apk --split-per-abi --target aarch64 x86_64`：

- **不打 debug 包**：`--apk` 不带 `--debug` 就是 Gradle 的 `release` build type（未签名时会产出 `*-release-unsigned.apk`，签名配置注入后应为 `app-<arch>-release.apk`；「Prepare release APKs」步骤会断言签名后的文件名存在）。
- **按 ABI 拆分**：`--split-per-abi` 让 CLI 走 `assemble<Arch>Release` 任务，产物落在 `app/build/outputs/apk/<arch>/release/`。只构建 `aarch64` 与 `x86_64` 两个目标——`armeabi-v7a` / `x86` 已不再单独分发，universal 包从 ~114 MB 降到单 ABI 的 ~30 MB。
- **体积优化**：`build.gradle.kts` 的 release 块保留 AGP 的 `optimization { enable = true }`（R8 + 资源压缩）。真正的大头是原生库符号：release 的 `libendprotocol_lib.so` 带着 `.symtab` / `.debug_line`，arm64 未 strip 时是 ~100 MB（APK 里几乎只剩这一个 `.so`），strip 后 ~18 MB。构建步骤因此设置 `CARGO_PROFILE_RELEASE_STRIP=symbols`，在链接期就去掉符号；该变量只作用于这一步，桌面构建不受影响。实测 arm64 单 ABI 包从 ~114 MB（universal）降到 ~19 MB。
- **构建期断言**（任一不满足即失败）：`apksigner verify` 通过；每个 APK 的 `lib/` 下**只能**有它自己的 ABI（出现第二个 ABI 说明悄悄退化成了 universal 包）；单包不超过 40 MB（超过说明符号又被塞回去了）。启动图标断言只在 arm64 包上做一次，因为它与 ABI 无关。

### 7.2 `latest.json` 的 Android 字段

各 ABI 的 APK 以 `endprotocol-android-<arch>-release.apk` 上传到同一 tag Release。清单里：

```json
"android": {
  "url": "https://github.com/…/endprotocol-android-arm64-release.apk",
  "assetName": "endprotocol-android-arm64-release.apk",
  "apks": {
    "arm64-v8a": { "url": "…", "assetName": "…" },
    "x86_64": { "url": "…", "assetName": "…" }
  }
}
```

顶层 `url` / `assetName` 指向 arm64 包，保留给只读这两个字段的旧客户端；`apks` 是按 ABI 的新结构。Android 客户端调用后端 `get_android_abi` 取本机 ABI，再据此挑 `apks[abi]`，取不到时回退顶层 `url`（兼容 `v0.1.7-pre3` 及更早的 universal 包）。

Android 的更新检查**同时支持两种更新源**：GitHub 源走 GitHub API 列 Release 再挑本机 ABI 的资产；镜像源直接读 `https://updates.msk-network.cn/<channel>/latest.json` 的 `android` 字段，不再访问 GitHub API。镜像 URL 形如 `<base>/<channel>/<tag>/<asset>`，与桌面端镜像布局一致。`download_android_apk` 的白名单同时接受 `github.com/mon3tr-dev/endprotocol/releases/download/` 与 `updates.msk-network.cn/{stable,preview}/` 两个来源。

稳定 tag 与预览 tag 使用同一构建流程，Release 的 prerelease 状态仍按版本号后缀判定。

发布 job 的第一步会校验 tag 形状（`v<major>.<minor>.<patch>` 或带 `-<prerelease>`），
格式不对直接中止：channel 判定完全依赖 `-` 后缀，打错 tag 会把 stable 包发成 preview。
注意这里**不**拿 `package.json` 的版本去比对 tag——仓库里 `package.json` 长期停在 `0.1.0`，
版本号由 tag 在构建期覆写（见 §6 的 "Local version stays 0.1.0"）。

### 7.3 非发布类工作流

除了 `release.yml`，仓库还有 8 个 workflow 与 2 个 `.github/` 配置。全部只在 GitHub
的托管 runner 上跑，不需要本机做任何事。

| 文件 | 触发 | 作用 | 是否阻断合并 |
| --- | --- | --- | --- |
| `ci.yml` | push→`master`、任意 PR、手动 | 类型检查、前端构建、clippy、Rust 测试、覆盖率 | **是** |
| `codeql.yml` | push→`master`、PR→`master`、每周一、手动 | CodeQL 静态安全分析（`actions` + `javascript-typescript`） | 否（只上报告警） |
| `dependency-review.yml` | PR→`master` | 比对依赖变更，拦高危漏洞与不允许的许可证 | **是** |
| `dependabot-auto-merge.yml` | Dependabot PR | patch/minor 自动合并，major 打 `ready-for-human` 等人工 | 否 |
| `pr-checks.yml` | PR | 标题符合 Conventional Commits、按路径打标签、超大 PR 提示 | 标题**是**，其余否 |
| `stale.yml` | 每天 02:41 UTC | 过期 issue/PR 打 `needs-info`，再过期自动关闭 | 否 |
| `lock-threads.yml` | 每周一 03:47 UTC | 锁定已关闭超过 180 天的讨论 | 否 |
| `cleanup-branches.yml` | 每周一 04:11 UTC、手动 | 删除已合并且最后提交 >30 天的远端分支 | 否 |

#### 7.3.0 Rust MSRV 是 1.95，但 CI 只用 stable

仓库的两处 `Cargo.toml` 都没有声明 `rust-version`，但依赖树里有更高要求：直接依赖
`sysinfo = "0.40"` 解析到 0.40.1，其 `rust-version` 是 **1.95**；`ort-sys 2.0.0-rc.15`
要 1.92、`tray-icon 0.25.1` 要 1.90、`uuid 1.29.1` 要 1.89。

所以 CI 的 Rust 矩阵里**不能**放 `1.90` 之类的旧版本——那会在解析依赖时直接失败。当前
`ci.yml` 用 `dtolnay/rust-toolchain@stable` 单一版本，等 `Cargo.toml` 补上
`rust-version = "1.95"` 之后可以再加一条 `1.95` 的 MSRV 校验 job。

#### 7.3.1 `ci.yml` 的门禁口径

四个 job，全部 `ubuntu-24.04`（原因见 §7.0），Rust 测试另加 `windows-latest`：

| job | 内容 | 失败是否阻断 |
| --- | --- | --- |
| `frontend` | `pnpm exec tsc --noEmit` + `pnpm build` | **是** |
| `rust-lint` | `cargo clippy --workspace --all-targets` 且 `-D clippy::correctness -D clippy::suspicious` | **是** |
| `rust-test` | `cargo test --workspace --lib --bins --tests` | **是** |
| `coverage` | `cargo llvm-cov --workspace --lib --bins --lcov` | 否（只归档产物） |

两点容易踩：

- **`rust-fmt` 已移除**：原先有一个 `continue-on-error: true` 的提示性 `rust-fmt` job，
  但仓库既有代码约 80 处未格式化，`cargo fmt --all -- --check` 每次都红、不提供任何信号，
  已于 2026-12-18 直接删除该 job。如果将来要恢复格式检查，应先单独提一个纯格式化的
  commit，再把它作为硬门禁加回来，不要恢复成永远红的软门禁。
- **clippy 为什么只卡两组**：`-D warnings` 会把既有的 90+ 条 style/complexity 告警全部
  算成错误。`correctness` 与 `suspicious` 是 clippy 判定的「几乎必然是真 bug」，仓库在这
  两组下是干净的，因此可以安全地设成硬门禁。新增的这类问题会直接让 PR 失败；其余分组的
  当前数量会写进 job summary，用来看趋势。
- **`secret_storage` 集成测试被排除**：`src-tauri/tests/secret_storage.rs` 走真实 OS 凭据库，
   Linux runner 没有 Secret Service，构造 `SecretStore` 会 panic。所以 Linux 上显式列
   `--test arknights_diag --test arknights_live --test feed_live`，Windows 上才是 `--tests`。
   `arknights_live` / `feed_live` 缺少凭据时会自行打印后返回，CI 里等于跳过。
   注意 Linux 上的**单元测试**仍会走降级加密文件后端：多个测试并行构造 `ConfigService`
   时曾偶发读到别的线程写了一半的 `secrets.key`（`secret key has wrong length`）。
   `file_backend::load_or_init` 现在先把新密钥写进带 pid 与序号的临时文件，再用
   `hard_link` 原子发布到最终路径，落败的线程读取已经完整的胜者文件。
- **联网测试不进入默认套件**：`services::game_launcher_service::notice_fallback_tests`
  里原来的两个 `#[tokio::test]` 直接打线上 `web/batch_proxy` 并比较两次请求的公告条数，
  线上公告一更新就会 19 != 18 随机失败（PR #21/#22/#23 的 `Rust coverage` 都被染红过）。
  现在它们改名为 `live_*` 并标 `#[ignore]`（手动 `cargo test -p endprotocol --lib notice_fallback_tests -- --ignored`），
  回落逻辑由同文件的 `notice_fallback_offline_tests` 用本地 `TcpListener` mock 做确定性验证
  （经 `GameLauncherService::notice_api_base` 仅测试可写字段重定向）。
- **共享全局标志的测试要自己串行**：`cancel_responsiveness_tests` 的两个用例读写同一个
  `DOWNLOAD_CANCELLED`，而 `cargo test` 默认多线程并行；曾因互相复位标志偶发
  `cancelled state must short-circuit the task`（PR #19 的 `Rust coverage`）。现在用模块内
  静态 `Mutex` + drop 守卫串行并复位，新增同类测试请沿用同一模式，不要依赖执行顺序。

覆盖率只归档不设阈值：`codecov/codecov-action` 带 `fail_ci_if_error: false`，并且只有仓库
配置了 `CODECOV_TOKEN` 才会执行那一步，否则整步跳过。

#### 7.3.2 `codeql.yml` 的语言选择

只分析 `actions` 与 `javascript-typescript`。**Rust 没有开**：CodeQL 对 Rust 仍是公共预览
特性，必须显式在 `languages:` 里点名（不会被自动探测），误报与解析失败率偏高，不适合当
门禁。Rust 侧的可疑代码交给 `ci.yml` 的 `clippy::correctness` / `clippy::suspicious` 覆盖。
若要试开，在 `matrix.language` 里加 `rust` 即可，失败就回退。

#### 7.3.3 首次启用需要手工做的事

工作流本身推上去就会跑，但下面几项需要在 GitHub 侧配一次：

1. **分支保护**（`master`）：required checks 为
   `Frontend (tsc + vite build)`、`Rust clippy (all targets)`、`Rust test (ubuntu-24.04)`、
   `Rust test (windows-latest)`、`Review dependency changes`、`Conventional Commits title`。
   `Rust coverage` 只归档，**不要**设为必需。
   仓库设置里还要打开 **Allow auto-merge**，否则 `dependabot-auto-merge.yml` 的
   `gh pr merge --auto` 会直接报错。
   ⚠️ **没有必需检查时 `--auto` 不是报错，而是等于「立刻合并」**：PR #6 在
   `Rust test (ubuntu-24.04)` 仍是 FAILURE 时 3 秒后就被合进了 master。因此
   `dependabot-auto-merge.yml` 现在会先查询 base 分支保护，确认至少要求了一个状态检查，
   才开启自动合并；保护被撤掉时该步直接失败，PR 停在红灯等人工。
2. **标签**：`labeler.yml` 引入了 `dependencies`、`github-actions`、`frontend`、`backend`、
   `i18n`、`android`、`area:updater`、`area:launcher`、`area:ocr`、`area:cards`。labeler
   在 job 有 `issues: write` 时会自动创建缺失的标签，但手工建一次更可控：
   ```bash
   gh label create dependencies --color 0366d6 --description "依赖与锁文件变更"
   gh label create github-actions --color 000000 --description "GitHub Actions 变更"
   gh label create frontend --color 1d76db --description "前端 src/ 变更"
   gh label create backend --color b60205 --description "Rust 后端变更"
   gh label create i18n --color fef2c0 --description "国际化文案变更"
   gh label create android --color a4c639 --description "Android 平台变更"
   ```
   `area:*` 系列的 4 个同理。
3. **`CODECOV_TOKEN`**（可选）：不配则覆盖率只作为 artifact 存 14 天。
4. **`dependabot.yml` 生效**：文件合入默认分支后才会被 Dependabot 读取；改配置不会立刻
   重跑，要等下一个 schedule 周期或手动触发一次 "Check for updates"。
5. **Renovate App**（cargo 依赖）：需要给仓库安装 [Mend 的 Renovate App](https://github.com/apps/renovate)。
   安装后它读取仓库根的 `renovate.json`，无需任何 secret。未安装时 cargo 依赖不会被自动更新，
   其余 workflow 不受影响。

#### 7.3.4 `pr-checks.yml` 为什么用 `pull_request`

原设计用 `pull_request_target`，因为只有它能在 fork 的 PR 上拿到可写 token。但实测本仓库
**该事件根本不可用**：任何 `pull_request_target` workflow 都直接 `startup_failure`（即使
只有一个 `echo` 的最小 workflow、即使 `types` 只留 `opened`/`reopened`）。因此改用
`pull_request`。

`pr-checks.yml` 仍然**全程不 checkout、不执行 PR 分支里的任何代码**——标题、文件列表、
规模统计都来自 API 返回的元数据。`pull_request` 的 token 对 fork PR 是只读的，所以
`Auto-label by paths` 与 `PR size hint` 两个写 job 用
`github.event.pull_request.head.repo.full_name == github.repository` 限定为同仓库分支的
PR；fork 的 PR 只跑只读的标题校验。同仓库的 Dependabot PR 两个 job 照常运行。

#### 7.3.5 依赖更新与自动合并

依赖更新分两条线，互不重叠：

| 生态 | 工具 | 配置 | 失败/暂停时的人工做法 |
| --- | --- | --- | --- |
| npm、github-actions | Dependabot | `.github/dependabot.yml` | 看 PR 检查，或 `gh pr close` 后等下一轮 |
| Rust/cargo | Renovate（Mend App） | 仓库根 `renovate.json` | 在 Dependency Dashboard issue 里勾选重试，或手动 `cargo update -p <crate>` |

**Dependabot**：每周一 05:00（Asia/Shanghai）检查一次 npm 与 github-actions，minor+patch
分组收进同一个 PR，major 单独开。**cargo 生态故意没有配**：Dependabot 的 cargo 更新器把
workspace 还原到临时目录 `dependabot_tmp_dir/` 时不带成员的 `build.rs`，而
`src-tauri/plugins/apk-installer` 与 `safe-area` 两个 Tauri 插件的 `Cargo.toml` 都声明了
`links = "..."`，cargo 因此报
"package specifies that it links to ... but does not have a custom build script"，
每一次 cargo 更新任务都失败。

⚠️ **不要试图删掉 `links` 来绕过**：`tauri-plugin` 的 `Builder::build()` 会强制检查
`CARGO_MANIFEST_LINKS`，缺失时构建脚本直接报
"tauri-plugin: package.links field in the Cargo manifest is not set, it should be set to
the same as package.name" 并以状态码 1 退出，Linux CI 的 clippy/test 会全部变红。这是
插件构建契约的一部分，必须在两份清单里保留。

**Renovate**：在它自己的容器里先克隆完整仓库（`build.rs` 在位）再跑 cargo，因此能正常
更新 Rust 依赖。`renovate.json` 的口径：

- `extends: ["config:recommended"]` + `enabledManagers: ["cargo"]`，只管 cargo，不和
  Dependabot 抢 npm/github-actions。
- 与 Dependabot 相同的节奏：每周一 00:00–06:59（Asia/Shanghai）。
- `ort` / `ort-sys` / `image` 在 `Cargo.toml` 里是 `=` 精确锁定的部署契约（模型的预处理
  与 ONNX Runtime），`enabled: false` 禁止自动升级，必须人工跟着 ONNX Runtime 一起验证。
- **非破坏性**（`matchIsBreaking: false`，即 semver minor/patch，且不含 0.x crate 改变
  `0.y` 的次版本跳变）的更新分组为 `cargo minor+patch`、`tauri crates`、`rustcrypto crates`
  三个 PR，并 `automerge: true`。Tauri crate 与 RustCrypto 栈必须成组升级的原因见上方
  「加密与校验」注与 Tauri 版本一致性说明。
- **破坏性**更新（semver major，或 0.x crate 的次版本跳变）逐个开 PR、不自动合并，打
  `ready-for-human` 等人工看 changelog。
- 所有 Renovate PR 带 `dependencies` 标签（`stale.yml` 豁免、`labeler.yml` 也会加）；
  Dependency Dashboard issue 同样带 `dependencies` 并豁免过期处理。
- 自动合并使用 GitHub 原生 auto-merge（`platformAutomerge: true`、`automergeStrategy:
  squash`、`rebaseWhen: behind-base-branch`），只有分支保护的 6 个必需检查全绿且分支
  基于最新 `master` 时 GitHub 才会合并。它和 Dependabot 一样依赖 `master` 分支保护与
  仓库设置里的 **Allow auto-merge** 保持开启。
- 提交与 PR 标题沿用 `chore(deps): ...`；Renovate 的 PR 作者是 bot，`pr-checks.yml` 会跳过
  人工标题规则，同仓库分支的 labeler 与 size hint 照常运行，`Review dependency changes`
  与 `ci.yml` 的必需检查照常把关。

`dependabot-auto-merge.yml` 的分级：

| 情况 | 处理 |
| --- | --- |
| `version-update:semver-patch` / `semver-minor` / `security-update` | 先确认 base 分支有必需状态检查，再 `gh pr merge --auto --squash --delete-branch`，等必需检查全绿才合并 |
| `direct:development` 的依赖 | 即使是 major 也自动合并（不进入运行时产物，且 CI 会先跑） |
| 其余 major | 加 `ready-for-human` 标签，等人工确认 changelog |

`dependabot.yml` 里显式 `ignore` 掉的（npm）：`typescript` / `vite` / `@vitejs/plugin-react`
的 major（与 Node 引擎要求绑死）。

---

## 8. 提交规范

每条提交信息必须遵循 [Conventional Commits](https://www.conventionalcommits.org/) 并携带前缀：

```
<type>(<scope>): <lowercase imperative summary, no trailing period>

<optional body: one bullet per coherent change>

<optional trailers, e.g. Co-authored-by: ...>
```

- **Types**: `feat`, `fix`, `docs`, `style`, `refactor`, `perf`, `test`, `build`, `ci`, `chore`
- **Scope** 可选但推荐，例如 `feat(launcher)`、`fix(updater)`、`docs(agents)`
- 无前缀的提交也有效，例如 `feat: enable cross-platform builds and updates`

保持一条连贯的更改 per commit；不相关的工作应分开提交。

提交前运行 §6 验证，并确保 `docs/` 索引已同步更新。禁止不带前缀提交，禁止将不相关功能混入现有提交。

PR 标题由 `pr-checks.yml` 按同一套规范校验（不合格会让 `Conventional Commits title` 这个
check 变红，见 §7.3.1）。三条例外要知道：

- **摘要可以用中文**。校验只拦以 **ASCII 大写字母**开头的摘要；中文没有大小写，
  `feat(launcher): 支持鸿蒙渠道分发` 是合法的。
- 摘要**不能以句号结尾**（中文的 `。` 也不允许被当成英文句号——正则只匹配 `.`，
  所以 `feat: 新增功能。` 会通过；但请按规范不写句尾标点）。
- 机器人（`user.type == 'Bot'`）开的 PR 跳过标题检查，Dependabot 生成的
  `chore(deps): bump ...` 与 Renovate 生成的 `chore(deps): update ...` 之类不受影响。
