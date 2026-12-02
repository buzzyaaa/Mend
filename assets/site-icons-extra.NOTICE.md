# Website icon attribution — extra brands

`site-icons-extra.json` holds 20 brand glyphs that the `logos` collection does not
include (Baidu, Zhihu, Bilibili, Alipay, Taobao, WeChat, QQ, NetEase, Xiaomi,
Huawei, Gitee, CSDN, Meituan, Wikipedia, Duolingo, Canva, Outlook, iCloud,
Amazon, Alibaba Cloud). They were baked with their brand color at build time, so
they render as full-color SVGs with no runtime tinting.

## Simple Icons

Source: [Simple Icons](https://simpleicons.org/) v16, v14 and v12
(`simple-icons` npm package, [CC0-1.0](https://creativecommons.org/publicdomain/zero/1.0/)).

v14/v12 assets are used only for brands that later versions removed
(Microsoft, Outlook, OneDrive, Teams, LinkedIn, Amazon, AWS, OpenAI, Heroku,
Adobe, Magento, Slack, Twilio, Canva, SendGrid).

No network requests are made at runtime: every glyph is bundled with the app.
