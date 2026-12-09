# 看锤子官网

静态首页由 `index.html`、`site.css` 和 `motion.js` 组成。直接打开 `index.html` 可预览。Android 版和电视版均指向成都服务器 `/download/` 下对应的 ARM64 APK。现有发布流程更新该路径下的文件，官网链接无需随版本修改。

每个按钮下方的二维码内嵌在 `index.html` 中，编码对应的 APK 下载地址。下载地址变更时，同步重新生成对应的二维码。

官网下载入口为 `https://governzz.xyz/`。IP 副入口 `https://8.137.148.214/official/` 共用同一份文件。推送三个静态文件的改动到 `custom` 分支，GitHub Actions 的「部署下载官网到成都」会将最新版本同步到 `/srv/kcz/official/`，并核对两个入口的 HTTPS 响应。

域名入口使用 `deploy/governzz.xyz.conf`，IP 副入口通过 `deploy/nginx.conf` 引入对应的 HTTPS 虚拟主机。更新 Nginx 配置后运行 `nginx -t` 并重新加载。仅更新静态文件时无需重新加载。
