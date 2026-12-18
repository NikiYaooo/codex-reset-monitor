import { SMTP_PRESETS } from "../../src/config.js";

export const PROVIDER_DEFS = [
  {
    id: "qq",
    label: "QQ 邮箱",
    domains: ["qq.com", "foxmail.com"],
    helpUrl: "https://mail.qq.com/",
    authLabel: "授权码",
    help: "登录 QQ 邮箱 → 设置 → 账号 → POP3/IMAP/SMTP 服务 → 开启服务 → 生成授权码。",
  },
  {
    id: "163",
    label: "163 邮箱",
    domains: ["163.com"],
    helpUrl: "https://mail.163.com/",
    authLabel: "授权码",
    help: "登录 163 邮箱 → 设置 → POP3/SMTP/IMAP → 开启服务 → 生成授权码。",
  },
  {
    id: "126",
    label: "126 邮箱",
    domains: ["126.com"],
    helpUrl: "https://mail.126.com/",
    authLabel: "授权码",
    help: "登录 126 邮箱 → 设置 → POP3/SMTP/IMAP → 开启服务 → 生成授权码。",
  },
  {
    id: "gmail",
    label: "Gmail",
    domains: ["gmail.com", "googlemail.com"],
    helpUrl: "https://myaccount.google.com/apppasswords",
    authLabel: "应用专用密码",
    help: "在 Google 账号中开启两步验证，然后生成应用专用密码。",
  },
  {
    id: "outlook",
    label: "Outlook / Hotmail",
    domains: ["outlook.com", "hotmail.com", "live.com"],
    helpUrl: "https://account.live.com/",
    authLabel: "应用专用密码",
    help: "在 Microsoft 账号安全设置中开启两步验证并生成应用专用密码。",
  },
  {
    id: "yahoo",
    label: "Yahoo 邮箱",
    domains: ["yahoo.com"],
    helpUrl: "https://mail.yahoo.com/",
    authLabel: "应用密码",
    help: "在 Yahoo 账号安全设置中生成应用密码。",
  },
  {
    id: "icloud",
    label: "iCloud 邮箱",
    domains: ["icloud.com", "me.com"],
    helpUrl: "https://www.icloud.com/mail/",
    authLabel: "App 专用密码",
    help: "在 Apple ID 安全设置中生成 App 专用密码。",
  },
  {
    id: "sina",
    label: "新浪邮箱",
    domains: ["sina.com"],
    helpUrl: "https://mail.sina.com.cn/",
    authLabel: "授权码",
    help: "在新浪邮箱设置中开启 SMTP 服务并生成授权码。",
  },
  {
    id: "139",
    label: "139 邮箱",
    domains: ["139.com"],
    helpUrl: "https://mail.10086.cn/",
    authLabel: "授权码",
    help: "在 139 邮箱设置中开启 SMTP 服务并生成授权码。",
  },
];

export const CUSTOM_PROVIDER = {
  id: "custom",
  label: "其他邮箱 / 自定义 SMTP",
  domains: [],
  helpUrl: null,
  authLabel: "SMTP 授权码 / 密码",
  help: "请以邮箱服务商的 SMTP 文档为准，手动填写 SMTP 主机、端口和加密方式。",
};

export function providerById(id) {
  if (id === "custom") {
    return CUSTOM_PROVIDER;
  }
  return PROVIDER_DEFS.find((provider) => provider.id === id) || null;
}

export function detectProviderFromEmail(email) {
  const domain = String(email || "").trim().toLowerCase().split("@").pop();
  if (!domain) {
    return null;
  }
  return PROVIDER_DEFS.find((provider) => provider.domains.includes(domain)) || null;
}

export function providerFromEnv(email, host) {
  const normalizedHost = String(host || "").trim().toLowerCase();
  if (normalizedHost) {
    const byHost = PROVIDER_DEFS.find((provider) => {
      const preset = SMTP_PRESETS[provider.domains[0]];
      return preset && preset.host.toLowerCase() === normalizedHost;
    });
    if (byHost) {
      return byHost.id;
    }
    return "custom";
  }
  const byDomain = detectProviderFromEmail(email);
  return byDomain ? byDomain.id : "custom";
}

export function providerPreset(providerId) {
  const provider = providerById(providerId);
  if (!provider || provider.id === "custom") {
    return null;
  }
  return SMTP_PRESETS[provider.domains[0]] || null;
}

export function publicProviderDefinitions() {
  return [...PROVIDER_DEFS, CUSTOM_PROVIDER].map((provider) => {
    const preset = providerPreset(provider.id);
    return {
      id: provider.id,
      label: provider.label,
      domains: provider.domains,
      helpUrl: provider.helpUrl,
      authLabel: provider.authLabel,
      help: provider.help,
      host: preset?.host || null,
      port: preset?.port || null,
      secure: preset?.secure ?? null,
      startTls: preset?.startTls ?? null,
    };
  });
}
