# 看锤子网页端

网页片库内置如意、非凡、暴风、红牛、360、金鹰、无尽、奇艺采集和快车 4K。打开即可搜索、选片和播放。网页服务读取片单，浏览器直接播放 HTTPS HLS 视频。观看进度保存在当前浏览器。

## 本地运行

启动网页服务后，浏览器就能读取内置片库并播放。

```powershell
Set-Location D:\tvbox\TV\web
npm ci
npm run build
npm start
```

使用构建 ZIP 时，解压后进入含有 `server.mjs` 的目录，运行 `node server.mjs` 即可省去构建步骤。

打开 [看锤子网页端](http://127.0.0.1:8765/)。在「片库」选片，或输入片名并点「搜索」。浏览片库和搜索结果时，滑到列表底部会自动加载更多。只有一个正片选项的电影会直接起播，其他影片可在弹窗选择线路和集数。剧集按集数从新到旧显示。切换片源时保留搜索词，点击侧栏「片库」会返回全部影片。

## 服务器部署

构建后使用 Node.js 24 LTS 运行 `server.mjs`。服务默认监听 `127.0.0.1:8765`。在 Nginx 中将网页根路径代理到该地址，并设置 `proxy_set_header Host 127.0.0.1:8765;`，这样页面、资源文件和 `/catalog/` 都会交给同一服务处理。已有站点若同时提供 App 更新或配置，应保留 `/update/` 和 `/config/` 的独立路由。

公网部署默认提供九个内置片源。下面的花卷桥接使用本机已授权的夸克账号，适用于本机运行。

## 片源接口

内置片源使用供应商公开的采集接口，配置位于 `public/sources.json` 和 `catalog.mjs`。浏览器新增的兼容接口及浏览记录保存在当前浏览器。

- [如意资源站帮助中心](https://ryzy.tv/help/)
- [非凡资源站帮助中心](https://ffzy.tv/help/)
- [暴风资源帮助中心](https://bfzy.tv/index.php/help.html)
- [红牛资源帮助中心](https://www.hongniuzy.com/help/)
- [快车资源帮助中心](https://kuaichezy.com/help/)

快车 4K 读取其「4K电影」分类，按 HLS 播放清单的分辨率筛选线路。影片搜索在网页服务中匹配该分类的片名。

## 花卷片库和点播转存

花卷 4K 的「全部」读取站点可分页的公开总目录，点击分类或搜索时读取对应结果。打开影片时读取其夸克分享中的可播放文件。点击选集后，服务查找并复用夸克根目录下的「Wexfnw」或旧目录「来自：分享」中的匹配文件。需要新转存时，使用夸克官方 CLI 传入选中文件的 FID 和「Wexfnw」的 FID。网页通过同源的 `/media/huajuan/` 地址读取 MP4，夸克签名地址留在本机后端。

本机使用已有的 `D:\tvbox\preview\openlist-probe` 状态。保持该目录的 OpenList 服务运行，并让 `quark-flower-service.mjs` 作为本机授权和媒体服务运行。在两个终端中分别运行下面的命令。

```powershell
$env:KCZ_QUARK_STATE_DIR = 'D:\tvbox\preview\openlist-probe'
$env:KCZ_QUARK_CLI = '<已授权的夸克官方 quark-drive.cjs 绝对路径>'
node quark-flower-service.mjs
```

```powershell
$env:KCZ_FLOWER_BRIDGE_PORT = '8768'
node server.mjs
```

在片源下拉选择「花卷 4K」后即可浏览或搜索。OpenList 专用挂载用已有授权取得转码播放地址。首次转存后，夸克可能需要一些时间生成浏览器可播放的转码版本。
