# OMORI Android 移植

用 Android 系统 WebView 运行工程里的 RPG Maker MV 游戏。APK 自带游戏资源，可离线游玩。桌面工程与 Android 共用上一级目录的素材和脚本。

## 构建与安装

需要 Node.js 18 或更高版本、JDK 17 或 21，以及 Android SDK Platform 35 和 Build Tools 35.0.0。让 `node` 位于 PATH 中，将 `JAVA_HOME` 指向 JDK。通过 `ANDROID_HOME` 或本目录的 `local.properties` 指定 SDK 位置。

在本目录运行以下命令。首次构建需要 Gradle 下载工具依赖，准备 APK 时还会在 `build` 下生成游戏资产副本。

```powershell
.\gradlew.bat assembleDebug
adb install -r ".\build\outputs\apk\debug\OMORI-debug.apk"
```

也可以将 APK 复制到 Android 8.0 或更高版本的设备上安装。调试版使用本机 Android 调试密钥签名。使用同一密钥构建并覆盖安装，可以保留应用私有目录中的游戏存档。

## 游玩与修改

横屏默认显示手柄提示。左侧十字键控制移动，右侧四键按 Xbox 手柄方位排列。下方 **A** 确认，右侧 **B** 取消或打开菜单，左侧 **X** 冲刺，上方 **Y** 换人。**LB / RB** 翻页，双矩形图标 **View** 对应切换。按住 **X** 时可以用另一只手滑动十字键。

在游戏设置的控制页面选择手柄一栏即可改键。等待输入时，触屏会临时显示 LT、RT 等备用键。完成后，游戏内提示随新映射更新。Android 系统返回键可以退出改键。

手机适配代码位于 `port` 和 `src/main`。构建任务从上级工程读取资源，将 YAML 转成运行时可直接解析的数据，并在打包副本中应用脚本改动。修改游戏内容后，重新运行同一条构建命令即可。
