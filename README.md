<p align="center">
  <a href="https://www.tencentcloud.com/act/pro/cps?intl_cps_key=2f4a8cf72cac09dbb3628515d50f836e" target="_blank" rel="sponsored noopener noreferrer">
    <img src="https://lvsir18.github.io/assets/img/tencent-cloud-promo.svg?v=2" width="100%" alt="腾讯云国际站限时特惠：Lighthouse、CVM 云服务器、云数据库低至 $1.68/月起（推广）">
  </a>
</p>
<p align="center"><sub>推广</sub> · <strong><a href="https://www.tencentcloud.com/act/pro/cps?intl_cps_key=2f4a8cf72cac09dbb3628515d50f836e" target="_blank" rel="sponsored noopener noreferrer">腾讯云国际站热门云产品限时特惠，低至 $1.68/月起 →</a></strong></p>

# lvsir18.github.io

吕旭杰（Xujie Lv）的个人主页源码，线上地址：[lvsir18.github.io](https://lvsir18.github.io/)。

纯静态 HTML / CSS / JS，无构建框架：

- `index.html`：页面主体
- `assets/`：样式、交互脚本、图片与横幅素材
- `data/`：项目、推荐仓库、学习笔记的配置数据
- `scripts/render-content.mjs`：根据 `data/` 渲染项目与推荐区块
- `scripts/fetch-star-counts.mjs`：抓取 GitHub Star 数并写入 `data/star-counts.json`
- `.github/workflows/update-star-counts.yml`：定时刷新 Star 数并触发 Pages 构建

## 本地预览

```bash
python3 -m http.server 8000
```

打开 <http://localhost:8000>。

## 内容更新

```bash
npm run content:check   # 检查生成区块是否与 data/ 一致
npm run content         # 重新生成项目与推荐区块
npm run stars           # 刷新 Star 数快照
```
