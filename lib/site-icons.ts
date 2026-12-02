// 站点图标：域名 → SVG Logos（CC0）图标名，默认匹配优先用 logos 集合。
// 域名表来自旧内置 Simple Icons 集；logos 没有的品牌沿用烘焙好的 brand: 图标。
import { ensureLogosIcons, hasLogosIcon, logosIconUrl } from './logos-icons'

export interface SiteIcon {
  /** 品牌展示名，用于无障碍标签。 */
  name: string
  /** 图片 data: URI；资源未加载完时为空串，加载后视图自动重画。 */
  readonly url: string
}

interface Match {
  name: string
  icon: string
}

/** 域名 → 品牌与图标全名。精确匹配，再做父域名回退。 */
const EXACT = new Map<string, Match>([
  ['google.com', { name: 'Google', icon: 'logos:google-icon' }],
  ['google.co.uk', { name: 'Google', icon: 'logos:google-icon' }],
  ['google.de', { name: 'Google', icon: 'logos:google-icon' }],
  ['google.fr', { name: 'Google', icon: 'logos:google-icon' }],
  ['google.es', { name: 'Google', icon: 'logos:google-icon' }],
  ['google.it', { name: 'Google', icon: 'logos:google-icon' }],
  ['google.nl', { name: 'Google', icon: 'logos:google-icon' }],
  ['google.pl', { name: 'Google', icon: 'logos:google-icon' }],
  ['google.se', { name: 'Google', icon: 'logos:google-icon' }],
  ['google.no', { name: 'Google', icon: 'logos:google-icon' }],
  ['google.dk', { name: 'Google', icon: 'logos:google-icon' }],
  ['google.fi', { name: 'Google', icon: 'logos:google-icon' }],
  ['google.ch', { name: 'Google', icon: 'logos:google-icon' }],
  ['google.at', { name: 'Google', icon: 'logos:google-icon' }],
  ['google.be', { name: 'Google', icon: 'logos:google-icon' }],
  ['google.com.br', { name: 'Google', icon: 'logos:google-icon' }],
  ['google.com.mx', { name: 'Google', icon: 'logos:google-icon' }],
  ['google.com.ar', { name: 'Google', icon: 'logos:google-icon' }],
  ['google.co.jp', { name: 'Google', icon: 'logos:google-icon' }],
  ['google.co.kr', { name: 'Google', icon: 'logos:google-icon' }],
  ['google.com.au', { name: 'Google', icon: 'logos:google-icon' }],
  ['google.co.nz', { name: 'Google', icon: 'logos:google-icon' }],
  ['google.co.in', { name: 'Google', icon: 'logos:google-icon' }],
  ['google.com.sg', { name: 'Google', icon: 'logos:google-icon' }],
  ['google.com.hk', { name: 'Google', icon: 'logos:google-icon' }],
  ['google.com.tw', { name: 'Google', icon: 'logos:google-icon' }],
  ['google.cn', { name: 'Google', icon: 'logos:google-icon' }],
  ['google.com.cn', { name: 'Google', icon: 'logos:google-icon' }],
  ['gmail.com', { name: 'Gmail', icon: 'logos:google-gmail-2020' }],
  ['mail.google.com', { name: 'Gmail', icon: 'logos:google-gmail-2020' }],
  ['youtube.com', { name: 'YouTube', icon: 'logos:youtube-icon' }],
  ['youtu.be', { name: 'YouTube', icon: 'logos:youtube-icon' }],
  ['drive.google.com', { name: 'Google Drive', icon: 'logos:google-drive' }],
  ['calendar.google.com', { name: 'Google Calendar', icon: 'logos:google-calendar' }],
  ['photos.google.com', { name: 'Google Photos', icon: 'logos:google-photos' }],
  ['microsoft.com', { name: 'Microsoft', icon: 'logos:microsoft-icon' }],
  ['microsoftonline.com', { name: 'Microsoft', icon: 'logos:microsoft-icon' }],
  ['live.com', { name: 'Microsoft', icon: 'logos:microsoft-icon' }],
  ['msn.com', { name: 'Microsoft', icon: 'logos:microsoft-icon' }],
  ['office.com', { name: 'Microsoft', icon: 'logos:microsoft-icon' }],
  ['azure.com', { name: 'Microsoft', icon: 'logos:microsoft-icon' }],
  ['office365.com', { name: 'Microsoft', icon: 'logos:microsoft-icon' }],
  ['sharepoint.com', { name: 'Microsoft', icon: 'logos:microsoft-icon' }],
  ['outlook.com', { name: 'Outlook', icon: 'brand:outlook' }],
  ['hotmail.com', { name: 'Outlook', icon: 'brand:outlook' }],
  ['outlook.office.com', { name: 'Outlook', icon: 'brand:outlook' }],
  ['onedrive.com', { name: 'OneDrive', icon: 'logos:microsoft-onedrive' }],
  ['onedrive.live.com', { name: 'OneDrive', icon: 'logos:microsoft-onedrive' }],
  ['teams.microsoft.com', { name: 'Microsoft Teams', icon: 'logos:microsoft-teams' }],
  ['teams.com', { name: 'Microsoft Teams', icon: 'logos:microsoft-teams' }],
  ['github.com', { name: 'GitHub', icon: 'logos:github-icon' }],
  ['github.io', { name: 'GitHub', icon: 'logos:github-icon' }],
  ['github.dev', { name: 'GitHub', icon: 'logos:github-icon' }],
  ['gitlab.com', { name: 'GitLab', icon: 'logos:gitlab-icon' }],
  ['gitlab.io', { name: 'GitLab', icon: 'logos:gitlab-icon' }],
  ['bitbucket.org', { name: 'Bitbucket', icon: 'logos:bitbucket' }],
  ['stackoverflow.com', { name: 'Stack Overflow', icon: 'logos:stackoverflow-icon' }],
  ['stackexchange.com', { name: 'Stack Overflow', icon: 'logos:stackoverflow-icon' }],
  ['reddit.com', { name: 'Reddit', icon: 'logos:reddit-icon' }],
  ['redd.it', { name: 'Reddit', icon: 'logos:reddit-icon' }],
  ['x.com', { name: 'X', icon: 'logos:x' }],
  ['twitter.com', { name: 'X', icon: 'logos:x' }],
  ['t.co', { name: 'X', icon: 'logos:x' }],
  ['facebook.com', { name: 'Facebook', icon: 'logos:facebook' }],
  ['fb.com', { name: 'Facebook', icon: 'logos:facebook' }],
  ['messenger.com', { name: 'Facebook', icon: 'logos:facebook' }],
  ['instagram.com', { name: 'Instagram', icon: 'logos:instagram-icon' }],
  ['linkedin.com', { name: 'LinkedIn', icon: 'logos:linkedin-icon' }],
  ['lnkd.in', { name: 'LinkedIn', icon: 'logos:linkedin-icon' }],
  ['discord.com', { name: 'Discord', icon: 'logos:discord-icon' }],
  ['discord.gg', { name: 'Discord', icon: 'logos:discord-icon' }],
  ['telegram.org', { name: 'Telegram', icon: 'logos:telegram' }],
  ['t.me', { name: 'Telegram', icon: 'logos:telegram' }],
  ['whatsapp.com', { name: 'WhatsApp', icon: 'logos:whatsapp-icon' }],
  ['wa.me', { name: 'WhatsApp', icon: 'logos:whatsapp-icon' }],
  ['slack.com', { name: 'Slack', icon: 'logos:slack-icon' }],
  ['notion.so', { name: 'Notion', icon: 'logos:notion-icon' }],
  ['notion.site', { name: 'Notion', icon: 'logos:notion-icon' }],
  ['figma.com', { name: 'Figma', icon: 'logos:figma' }],
  ['dropbox.com', { name: 'Dropbox', icon: 'logos:dropbox' }],
  ['icloud.com', { name: 'iCloud', icon: 'brand:icloud' }],
  ['apple.com', { name: 'Apple', icon: 'logos:apple' }],
  ['amazon.com', { name: 'Amazon', icon: 'brand:amazon' }],
  ['amazon.co.uk', { name: 'Amazon', icon: 'brand:amazon' }],
  ['amazon.de', { name: 'Amazon', icon: 'brand:amazon' }],
  ['amazon.fr', { name: 'Amazon', icon: 'brand:amazon' }],
  ['amazon.es', { name: 'Amazon', icon: 'brand:amazon' }],
  ['amazon.it', { name: 'Amazon', icon: 'brand:amazon' }],
  ['amazon.nl', { name: 'Amazon', icon: 'brand:amazon' }],
  ['amazon.co.jp', { name: 'Amazon', icon: 'brand:amazon' }],
  ['amazon.com.au', { name: 'Amazon', icon: 'brand:amazon' }],
  ['amazon.com.br', { name: 'Amazon', icon: 'brand:amazon' }],
  ['amazon.ca', { name: 'Amazon', icon: 'brand:amazon' }],
  ['amazon.in', { name: 'Amazon', icon: 'brand:amazon' }],
  ['amazon.cn', { name: 'Amazon', icon: 'brand:amazon' }],
  ['amazonwebservices.com', { name: 'AWS', icon: 'logos:aws' }],
  ['aws.amazon.com', { name: 'AWS', icon: 'logos:aws' }],
  ['netflix.com', { name: 'Netflix', icon: 'logos:netflix-icon' }],
  ['spotify.com', { name: 'Spotify', icon: 'logos:spotify-icon' }],
  ['paypal.com', { name: 'PayPal', icon: 'logos:paypal' }],
  ['stripe.com', { name: 'Stripe', icon: 'logos:stripe' }],
  ['cloudflare.com', { name: 'Cloudflare', icon: 'logos:cloudflare-icon' }],
  ['wordpress.com', { name: 'WordPress', icon: 'logos:wordpress-icon' }],
  ['wordpress.org', { name: 'WordPress', icon: 'logos:wordpress-icon' }],
  ['npmjs.com', { name: 'npm', icon: 'logos:npm-icon' }],
  ['docker.com', { name: 'Docker', icon: 'logos:docker-icon' }],
  ['docker.io', { name: 'Docker', icon: 'logos:docker-icon' }],
  ['jetbrains.com', { name: 'JetBrains', icon: 'logos:jetbrains-icon' }],
  ['steampowered.com', { name: 'Steam', icon: 'logos:steam' }],
  ['steamcommunity.com', { name: 'Steam', icon: 'logos:steam' }],
  ['zoom.us', { name: 'Zoom', icon: 'logos:zoom-icon' }],
  ['openai.com', { name: 'OpenAI', icon: 'logos:openai-icon' }],
  ['chatgpt.com', { name: 'OpenAI', icon: 'logos:openai-icon' }],
  ['claude.ai', { name: 'Claude', icon: 'logos:claude-icon' }],
  ['anthropic.com', { name: 'Claude', icon: 'logos:claude-icon' }],
  ['deepseek.com', { name: 'DeepSeek', icon: 'logos:deepseek-icon' }],
  ['gemini.google.com', { name: 'Gemini', icon: 'logos:google-gemini-icon' }],
  ['perplexity.ai', { name: 'Perplexity', icon: 'logos:perplexity-icon' }],
  ['huggingface.co', { name: 'Hugging Face', icon: 'logos:hugging-face-icon' }],
  ['vercel.com', { name: 'Vercel', icon: 'logos:vercel-icon' }],
  ['netlify.com', { name: 'Netlify', icon: 'logos:netlify-icon' }],
  ['netlify.app', { name: 'Netlify', icon: 'logos:netlify-icon' }],
  ['heroku.com', { name: 'Heroku', icon: 'logos:heroku-icon' }],
  ['herokuapp.com', { name: 'Heroku', icon: 'logos:heroku-icon' }],
  ['digitalocean.com', { name: 'DigitalOcean', icon: 'logos:digital-ocean-icon' }],
  ['alibabacloud.com', { name: 'Alibaba Cloud', icon: 'brand:alibabacloud' }],
  ['tiktok.com', { name: 'TikTok', icon: 'logos:tiktok-icon' }],
  ['douyin.com', { name: 'TikTok', icon: 'logos:tiktok-icon' }],
  ['zhihu.com', { name: '知乎', icon: 'brand:zhihu' }],
  ['bilibili.com', { name: '哔哩哔哩', icon: 'brand:bilibili' }],
  ['baidu.com', { name: '百度', icon: 'brand:baidu' }],
  ['alipay.com', { name: '支付宝', icon: 'brand:alipay' }],
  ['taobao.com', { name: '淘宝', icon: 'brand:taobao' }],
  ['tmall.com', { name: '淘宝', icon: 'brand:taobao' }],
  ['wechat.com', { name: '微信', icon: 'brand:wechat' }],
  ['weixin.qq.com', { name: '微信', icon: 'brand:wechat' }],
  ['qq.com', { name: 'QQ', icon: 'brand:qq' }],
  ['163.com', { name: '网易云音乐', icon: 'brand:netease' }],
  ['music.163.com', { name: '网易云音乐', icon: 'brand:netease' }],
  ['netease.com', { name: '网易云音乐', icon: 'brand:netease' }],
  ['xiaomi.com', { name: '小米', icon: 'brand:xiaomi' }],
  ['mi.com', { name: '小米', icon: 'brand:xiaomi' }],
  ['huawei.com', { name: '华为', icon: 'brand:huawei' }],
  ['gitee.com', { name: 'Gitee', icon: 'brand:gitee' }],
  ['csdn.net', { name: 'CSDN', icon: 'brand:csdn' }],
  ['meituan.com', { name: '美团', icon: 'brand:meituan' }],
  ['mozilla.org', { name: 'Firefox', icon: 'logos:firefox' }],
  ['firefox.com', { name: 'Firefox', icon: 'logos:firefox' }],
  ['wikipedia.org', { name: 'Wikipedia', icon: 'brand:wikipedia' }],
  ['khanacademy.org', { name: 'Khan Academy', icon: 'logos:khan-academy-icon' }],
  ['coursera.org', { name: 'Coursera', icon: 'logos:coursera' }],
  ['udemy.com', { name: 'Udemy', icon: 'logos:udemy-icon' }],
  ['duolingo.com', { name: 'Duolingo', icon: 'brand:duolingo' }],
  ['linear.app', { name: 'Linear', icon: 'logos:linear-icon' }],
  ['python.org', { name: 'Python', icon: 'logos:python' }],
  ['pypi.org', { name: 'Python', icon: 'logos:python' }],
  ['rust-lang.org', { name: 'Rust', icon: 'logos:rust' }],
  ['crates.io', { name: 'Rust', icon: 'logos:rust' }],
  ['linux.org', { name: 'Linux', icon: 'logos:linux-tux' }],
  ['ubuntu.com', { name: 'Ubuntu', icon: 'logos:ubuntu' }],
  ['android.com', { name: 'Android', icon: 'logos:android-icon' }],
  ['play.google.com', { name: 'Android', icon: 'logos:android-icon' }],
  ['jira.com', { name: 'Jira', icon: 'logos:jira' }],
  ['atlassian.net', { name: 'Jira', icon: 'logos:jira' }],
  ['trello.com', { name: 'Trello', icon: 'logos:trello' }],
  ['asana.com', { name: 'Asana', icon: 'logos:asana-icon' }],
  ['clickup.com', { name: 'ClickUp', icon: 'logos:clickup-icon' }],
  ['miro.com', { name: 'Miro', icon: 'logos:miro-icon' }],
  ['canva.com', { name: 'Canva', icon: 'brand:canva' }],
  ['webflow.com', { name: 'Webflow', icon: 'logos:webflow' }],
  ['squarespace.com', { name: 'Squarespace', icon: 'logos:squarespace' }],
  ['shopify.com', { name: 'Shopify', icon: 'logos:shopify' }],
  ['myshopify.com', { name: 'Shopify', icon: 'logos:shopify' }],
  ['woocommerce.com', { name: 'WooCommerce', icon: 'logos:woocommerce-icon' }],
  ['magento.com', { name: 'Magento', icon: 'logos:magento' }],
  ['salesforce.com', { name: 'Salesforce', icon: 'logos:salesforce' }],
  ['force.com', { name: 'Salesforce', icon: 'logos:salesforce' }],
  ['hubspot.com', { name: 'HubSpot', icon: 'logos:hubspot' }],
  ['zendesk.com', { name: 'Zendesk', icon: 'logos:zendesk-icon' }],
  ['intercom.com', { name: 'Intercom', icon: 'logos:intercom-icon' }],
  ['mailchimp.com', { name: 'Mailchimp', icon: 'logos:mailchimp-icon' }],
  ['twilio.com', { name: 'Twilio', icon: 'logos:twilio-icon' }],
  ['auth0.com', { name: 'Auth0', icon: 'logos:auth0-icon' }],
  ['okta.com', { name: 'Okta', icon: 'logos:okta-icon' }],
  ['sentry.io', { name: 'Sentry', icon: 'logos:sentry-icon' }],
  ['datadoghq.com', { name: 'Datadog', icon: 'logos:datadog-icon' }],
  ['grafana.com', { name: 'Grafana', icon: 'logos:grafana' }],
  ['postman.com', { name: 'Postman', icon: 'logos:postman-icon' }],
  ['mongodb.com', { name: 'MongoDB', icon: 'logos:mongodb-icon' }],
  ['mongodb.net', { name: 'MongoDB', icon: 'logos:mongodb-icon' }],
  ['postgresql.org', { name: 'PostgreSQL', icon: 'logos:postgresql' }],
  ['mysql.com', { name: 'MySQL', icon: 'logos:mysql-icon' }],
  ['redis.io', { name: 'Redis', icon: 'logos:redis' }],
  ['sqlite.org', { name: 'SQLite', icon: 'logos:sqlite' }],
  ['elastic.co', { name: 'Elasticsearch', icon: 'logos:elasticsearch' }],
  ['kubernetes.io', { name: 'Kubernetes', icon: 'logos:kubernetes' }],
  ['terraform.io', { name: 'Terraform', icon: 'logos:terraform-icon' }],
  ['nginx.org', { name: 'NGINX', icon: 'logos:nginx' }],
  ['nginx.com', { name: 'NGINX', icon: 'logos:nginx' }],
  ['jenkins.io', { name: 'Jenkins', icon: 'logos:jenkins' }],
  ['git-scm.com', { name: 'Git', icon: 'logos:git-icon' }],
  ['adobe.com', { name: 'Adobe', icon: 'logos:adobe-icon' }],
  ['sketch.com', { name: 'Sketch', icon: 'logos:sketch' }],
  ['sendgrid.com', { name: 'SendGrid', icon: 'logos:sendgrid-icon' }],
  ['bing.com', { name: 'Bing', icon: 'logos:bing' }],
])

/** 通用后缀：不作为品牌名参与兜底匹配。 */
const SUFFIX = new Set([
  'com',
  'org',
  'net',
  'edu',
  'gov',
  'io',
  'dev',
  'app',
  'co',
  'cn',
  'uk',
  'de',
  'fr',
  'jp',
  'info',
  'biz',
  'xyz',
  'ai',
  'me',
  'tv',
  'cc',
  'xyz',
])

/** 尝试把任意域名映射到 logos 集合：优先 `xxx-icon` 方形变体，其次 `xxx`。 */
function genericIcon(host: string): Match | null {
  const labels = host.split('.').filter((label) => label && !SUFFIX.has(label))
  // 从主域名往子域名方向找，避免 `www` / `docs` 这类前缀抢先命中。
  for (const label of labels.reverse()) {
    if (label.length < 3) continue
    for (const candidate of [`logos:${label}-icon`, `logos:${label}`, `brand:${label}`]) {
      if (!hasLogosIcon(candidate)) continue
      const name = label.replace(/-/g, ' ').replace(/\b\w/g, (ch) => ch.toUpperCase())
      return { name, icon: candidate }
    }
  }
  return null
}

/** 触发按需加载；重复调用安全。 */
export function ensureSiteIcons(): Promise<void> {
  return ensureLogosIcons()
}

export function siteIconForUrl(url: string | null | undefined): SiteIcon | null {
  const raw = typeof url === 'string' ? url.trim() : ''
  if (!raw) return null

  let host: string
  try {
    const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`
    host = new URL(withScheme).hostname.toLowerCase()
  } catch {
    return null
  }
  if (host.startsWith('www.')) host = host.slice(4)

  let match: Match | null = EXACT.get(host) ?? null
  if (!match) {
    for (let dot = host.indexOf('.'); dot !== -1; dot = host.indexOf('.', dot + 1)) {
      const hit = EXACT.get(host.slice(dot + 1))
      if (hit) {
        match = hit
        break
      }
    }
  }
  if (!match) match = genericIcon(host)
  if (!match) return null

  void ensureLogosIcons()
  const icon = match.icon
  return {
    name: match.name,
    get url() {
      return logosIconUrl(icon)
    },
  }
}
