(() => {
  "use strict";

  const bootstrapElement = document.getElementById("setup-bootstrap");
  if (!bootstrapElement) {
    document.body.textContent = "配置页面加载失败：缺少初始化数据。";
    return;
  }

  let bootstrap;
  try {
    bootstrap = JSON.parse(bootstrapElement.textContent);
  } catch {
    document.body.textContent = "配置页面加载失败：初始化数据格式错误。";
    return;
  }

  const token = bootstrap.token;
  const providerList = Array.isArray(bootstrap.providers) ? bootstrap.providers : [];
  const providerById = new Map(providerList.map((provider) => [provider.id, provider]));
  let currentConfig = bootstrap.config;
  let actionBusy = false;
  let jobRunning = false;
  let pollTimer = null;

  const $ = (id) => document.getElementById(id);
  const channelPanels = {
    email: $("email-panel"),
    pushplus: $("pushplus-panel"),
    telegram: $("telegram-panel"),
  };
  const channelToggles = {
    email: $("email-enabled"),
    pushplus: $("pushplus-enabled"),
    telegram: $("telegram-enabled"),
  };

  const sourceDefs = [
    {
      id: "codexreset-live",
      checkbox: "source-codexreset-live",
      priority: "priority-codexreset-live",
    },
    {
      id: "codex-resets",
      checkbox: "source-codex-resets",
      priority: "priority-codex-resets",
    },
    {
      id: "whenaireset",
      checkbox: "source-whenaireset",
      priority: "priority-whenaireset",
    },
  ];

  const elements = {
    provider: $("email-provider"),
    emailAddress: $("email-address"),
    emailAuth: $("email-authcode"),
    emailAuthLabel: $("email-auth-label"),
    emailSecretHint: $("email-secret-hint"),
    emailRecipient: $("email-recipient"),
    emailSenderName: $("email-sender-name"),
    emailCustom: $("email-custom"),
    emailCustomHost: $("email-custom-host"),
    emailCustomPort: $("email-custom-port"),
    emailCustomSecurity: $("email-custom-security"),
    providerHelp: $("provider-help"),
    pushplusToken: $("pushplus-token"),
    pushplusTopic: $("pushplus-topic"),
    pushplusSecretHint: $("pushplus-secret-hint"),
    telegramToken: $("telegram-token"),
    telegramChatId: $("telegram-chat-id"),
    telegramSecretHint: $("telegram-secret-hint"),
    form: $("setup-form"),
    formMessage: $("form-message"),
    saveButton: $("save-button"),
    testButton: $("test-button"),
    deployButton: $("deploy-button"),
    jobPanel: $("job-panel"),
    jobTitle: $("job-title"),
    jobStatus: $("job-status"),
    jobHint: $("job-hint"),
    jobLog: $("job-log"),
    jobResult: $("job-result"),
  };

  function detectProviderFromEmail(email) {
    const domain = String(email || "").trim().toLowerCase().split("@").pop();
    if (!domain) {
      return null;
    }
    return providerList.find((provider) => provider.domains?.includes(domain)) || null;
  }

  function setMessage(type, text) {
    if (!text) {
      elements.formMessage.className = "message hidden";
      elements.formMessage.textContent = "";
      return;
    }
    elements.formMessage.className = `message ${type}`;
    elements.formMessage.textContent = text;
  }

  function updateButtons() {
    const disabled = actionBusy || jobRunning;
    elements.saveButton.disabled = disabled;
    elements.testButton.disabled = disabled;
    elements.deployButton.disabled = disabled;
  }

  function populateProviders() {
    elements.provider.replaceChildren();
    const auto = document.createElement("option");
    auto.value = "auto";
    auto.textContent = "自动识别（按邮箱域名）";
    elements.provider.append(auto);
    for (const provider of providerList) {
      const option = document.createElement("option");
      option.value = provider.id;
      option.textContent = provider.label;
      elements.provider.append(option);
    }
  }

  function providerHelpContent(selectedId, email) {
    const detected = detectProviderFromEmail(email);
    let provider = null;
    let warning = "";
    if (selectedId === "auto") {
      if (!String(email || "").trim()) {
        const intro = document.createElement("span");
        intro.textContent =
          "填写邮箱后会自动识别服务商并显示对应的授权码获取方式。常见邮箱不需要手动填写 SMTP 主机。";
        elements.providerHelp.replaceChildren(intro);
        return;
      }
      provider = detected;
      if (!detected) {
        warning = "无法自动识别这个邮箱域名。请选择“其他邮箱 / 自定义 SMTP”并填写 SMTP 主机。";
      }
    } else if (selectedId === "custom") {
      provider = providerById.get("custom");
    } else {
      provider = providerById.get(selectedId) || null;
      if (provider && detected && detected.id !== selectedId) {
        warning = "所选邮箱类型与邮箱地址的域名不匹配。";
      }
    }

    elements.providerHelp.replaceChildren();
    if (!provider) {
      const warningSpan = document.createElement("span");
      warningSpan.className = "provider-warning";
      warningSpan.textContent =
        warning || "请选择邮箱服务商，或使用“其他邮箱 / 自定义 SMTP”。";
      elements.providerHelp.append(warningSpan);
      return;
    }

    const head = document.createElement("strong");
    head.textContent = provider.label;
    elements.providerHelp.append(head);

    if (provider.helpUrl) {
      const link = document.createElement("a");
      link.href = provider.helpUrl;
      link.target = "_blank";
      link.rel = "noreferrer";
      link.textContent = " 打开邮箱设置";
      elements.providerHelp.append(link);
    }

    const help = document.createElement("span");
    help.textContent = ` ${provider.help}`;
    elements.providerHelp.append(help);

    if (provider.host) {
      const meta = document.createElement("span");
      meta.className = "provider-meta";
      const security = provider.secure
        ? "SSL/TLS"
        : provider.startTls
          ? "STARTTLS"
          : "无加密";
      meta.textContent = `SMTP: ${provider.host}:${provider.port} · ${security}`;
      elements.providerHelp.append(meta);
    }

    if (warning) {
      const warningSpan = document.createElement("span");
      warningSpan.className = "provider-warning";
      warningSpan.textContent = warning;
      elements.providerHelp.append(warningSpan);
    }
  }

  function updateEmailProviderView() {
    const selectedId = elements.provider.value || "auto";
    const custom = selectedId === "custom";
    elements.emailCustom.classList.toggle("hidden", !custom);
    if (custom && !elements.emailCustomPort.value) {
      elements.emailCustomPort.value = "465";
    }
    if (custom && !elements.emailCustomSecurity.value) {
      elements.emailCustomSecurity.value = "tls";
    }
    providerHelpContent(selectedId, elements.emailAddress.value);
    const provider =
      selectedId === "custom"
        ? providerById.get("custom")
        : selectedId === "auto"
          ? detectProviderFromEmail(elements.emailAddress.value)
          : providerById.get(selectedId);
    elements.emailAuthLabel.textContent = `邮箱${provider?.authLabel || "授权码"}`;
  }

  function updateSecretHints() {
    const emailConfigured = Boolean(currentConfig?.email?.hasPassword);
    elements.emailAuth.placeholder = emailConfigured
      ? "已保存，留空保持不变"
      : "邮箱服务商生成的授权码";
    elements.emailSecretHint.textContent = emailConfigured
      ? "已保存授权码。留空将保持当前授权码不变。"
      : "授权码不是邮箱登录密码。";
    elements.pushplusToken.placeholder = currentConfig?.pushplus?.tokenConfigured
      ? "已保存，留空保持不变"
      : "用户 Token 或消息 Token";
    elements.pushplusSecretHint.textContent = currentConfig?.pushplus?.tokenConfigured
      ? "已保存 Token。留空将保持当前 Token 不变。"
      : "留空表示保留已保存的 Token。";
    elements.telegramToken.placeholder = currentConfig?.telegram?.tokenConfigured
      ? "已保存，留空保持不变"
      : "BotFather 给你的 Token";
    elements.telegramSecretHint.textContent = currentConfig?.telegram?.tokenConfigured
      ? "已保存 Bot Token。留空将保持当前 Token 不变。"
      : "留空表示保留已保存的 Bot Token。";
  }

  function updateChannelVisibility() {
    for (const [name, toggle] of Object.entries(channelToggles)) {
      const enabled = toggle.checked;
      channelPanels[name].classList.toggle("hidden", !enabled);
      document
        .querySelector(`.channel-card[data-channel="${name}"]`)
        ?.classList.toggle("selected", enabled);
    }
  }

  function applyInitialValues() {
    const config = currentConfig;
    elements.provider.value = config.email.provider || "auto";
    elements.emailAddress.value = config.email.address || "";
    elements.emailRecipient.value = config.email.recipient || "";
    elements.emailSenderName.value = config.email.senderName || "Codex 重置监控";
    elements.emailAuth.value = "";
    elements.emailCustomHost.value = config.email.custom?.host || "";
    elements.emailCustomPort.value = config.email.custom?.port || "";
    elements.emailCustomSecurity.value = config.email.custom?.security || "tls";

    elements.pushplusTopic.value = config.pushplus.topic || "";
    elements.pushplusToken.value = "";
    elements.telegramChatId.value = config.telegram.chatId || "";
    elements.telegramToken.value = "";

    channelToggles.email.checked = Boolean(config.email.enabled);
    channelToggles.pushplus.checked = Boolean(config.pushplus.enabled);
    channelToggles.telegram.checked = Boolean(config.telegram.enabled);

    const selectedSources = Array.isArray(config.sources) ? config.sources : [];
    for (const source of sourceDefs) {
      const checkbox = $(source.checkbox);
      const priority = $(source.priority);
      const index = selectedSources.indexOf(source.id);
      checkbox.checked = index >= 0;
      priority.value = String(index >= 0 ? index + 1 : sourceDefs.indexOf(source) + 1);
    }
    for (const source of sourceDefs) {
      $(source.checkbox).addEventListener("change", () => {
        if (!$(source.checkbox).checked) {
          return;
        }
        const priorityInput = $(source.priority);
        const current = Number.parseInt(priorityInput.value, 10);
        const usedByOthers = new Set();
        for (const other of sourceDefs) {
          if (other.id === source.id || !$(other.checkbox).checked) {
            continue;
          }
          const value = Number.parseInt($(other.priority).value, 10);
          if (Number.isFinite(value)) {
            usedByOthers.add(value);
          }
        }
        if (!Number.isFinite(current) || usedByOthers.has(current)) {
          for (let candidate = 1; candidate <= sourceDefs.length; candidate += 1) {
            if (!usedByOthers.has(candidate)) {
              priorityInput.value = String(candidate);
              break;
            }
          }
        }
      });
    }

    $("setting-max-attempts").value = String(config.settings.maxAttempts);
    $("setting-retry-base").value = String(config.settings.retryBaseMs);
    $("setting-source-timeout").value = String(config.settings.sourceTimeoutMs);
    $("setting-notify-existing").checked = Boolean(
      config.settings.notifyExistingOnFirstRun,
    );
    updateSecretHints();
    updateChannelVisibility();
    updateEmailProviderView();
  }

  function collectSources() {
    const selected = [];
    for (const source of sourceDefs) {
      if (!$(source.checkbox).checked) {
        continue;
      }
      const raw = $(source.priority).value.trim();
      const priority = Number.parseInt(raw, 10);
      if (!Number.isFinite(priority) || priority < 1) {
        throw new Error(`请为 ${source.id} 填写有效的优先级`);
      }
      selected.push({
        id: source.id,
        priority,
        fallbackOrder: sourceDefs.indexOf(source),
      });
    }
    if (selected.length === 0) {
      throw new Error("请至少启用一个数据源");
    }
    const used = new Set();
    for (const item of selected) {
      if (used.has(item.priority)) {
        throw new Error("数据源优先级不能重复");
      }
      used.add(item.priority);
    }
    selected.sort(
      (left, right) =>
        left.priority - right.priority || left.fallbackOrder - right.fallbackOrder,
    );
    return selected.map((item) => item.id);
  }

  function collectForm() {
    const sources = collectSources();
    return {
      email: {
        enabled: channelToggles.email.checked,
        provider: elements.provider.value,
        address: elements.emailAddress.value.trim(),
        authCode: elements.emailAuth.value.trim(),
        recipient: elements.emailRecipient.value.trim(),
        senderName: elements.emailSenderName.value.trim(),
        custom: {
          host: elements.emailCustomHost.value.trim(),
          port: elements.emailCustomPort.value.trim(),
          security: elements.emailCustomSecurity.value,
        },
      },
      pushplus: {
        enabled: channelToggles.pushplus.checked,
        token: elements.pushplusToken.value.trim(),
        topic: elements.pushplusTopic.value.trim(),
      },
      telegram: {
        enabled: channelToggles.telegram.checked,
        botToken: elements.telegramToken.value.trim(),
        chatId: elements.telegramChatId.value.trim(),
      },
      sources,
      settings: {
        maxAttempts: $("setting-max-attempts").value.trim(),
        retryBaseMs: $("setting-retry-base").value.trim(),
        sourceTimeoutMs: $("setting-source-timeout").value.trim(),
        notifyExistingOnFirstRun: $("setting-notify-existing").checked,
      },
    };
  }

  async function api(path, options = {}) {
    const headers = { "x-setup-token": token };
    if (options.body !== undefined) {
      headers["content-type"] = "application/json";
    }
    let response;
    try {
      response = await fetch(path, {
        method: options.method || "GET",
        headers,
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
      });
    } catch {
      throw new Error("无法连接本机配置服务，请确认终端里的 npm run setup 仍在运行");
    }
    let data = null;
    try {
      data = await response.json();
    } catch {
      throw new Error(`本机配置服务返回了无法解析的响应（HTTP ${response.status}）`);
    }
    if (!response.ok || data?.ok === false) {
      throw new Error(data?.error || `请求失败（HTTP ${response.status}）`);
    }
    return data;
  }

  async function saveConfig() {
    const data = await api("/api/save", {
      method: "POST",
      body: collectForm(),
    });
    currentConfig = data.config;
    elements.emailAuth.value = "";
    elements.emailAuth.type = "password";
    $("reveal-email-secret").setAttribute("aria-pressed", "false");
    elements.pushplusToken.value = "";
    elements.telegramToken.value = "";
    updateSecretHints();
    return data;
  }

  function setJobRunning(running) {
    jobRunning = running;
    updateButtons();
  }

  function renderJob(job) {
    if (!job) {
      elements.jobPanel.classList.add("hidden");
      return;
    }
    elements.jobPanel.classList.remove("hidden");
    elements.jobTitle.textContent = job.kind === "deploy" ? "一键部署" : "发送测试通知";
    elements.jobLog.textContent = job.lines?.join("\n") || "";
    elements.jobLog.scrollTop = elements.jobLog.scrollHeight;

    elements.jobStatus.className = "status-pill";
    if (job.running) {
      elements.jobStatus.textContent = "运行中";
      elements.jobStatus.classList.add("running");
    } else if (job.success) {
      elements.jobStatus.textContent = "完成";
      elements.jobStatus.classList.add("success");
    } else {
      elements.jobStatus.textContent = "失败";
      elements.jobStatus.classList.add("failure");
    }

    const logText = (job.lines || []).join("\n");
    const loginHint = job.running && /登录 Cloudflare|Allow|oauth2|authorization/i.test(logText);
    elements.jobHint.classList.toggle("hidden", !loginHint);

    elements.jobResult.replaceChildren();
    elements.jobResult.classList.toggle("hidden", Boolean(job.running));
    if (!job.running) {
      elements.jobResult.classList.toggle("failure", !job.success);
      if (job.success) {
        if (job.kind === "deploy") {
          const text = document.createElement("span");
          text.textContent = "部署完成。";
          elements.jobResult.append(text);
          if (job.url) {
            const link = document.createElement("a");
            link.href = `${job.url}/health`;
            link.target = "_blank";
            link.rel = "noreferrer";
            link.textContent = `${job.url}/health`;
            elements.jobResult.append(document.createElement("br"), link);
          }
        } else {
          elements.jobResult.textContent =
            "测试通知已发送，请检查收件箱（以及垃圾箱）。";
        }
      } else {
        elements.jobResult.textContent = "任务失败，请查看上面的日志。";
      }
    }
  }

  async function refreshJob() {
    try {
      const data = await api("/api/job");
      renderJob(data.job);
      if (data.job?.running) {
        setJobRunning(true);
        pollTimer = window.setTimeout(refreshJob, 900);
      } else {
        setJobRunning(false);
        if (data.job && !data.job.success && data.job.kind) {
          setMessage("error", "后台任务没有成功完成，请查看日志。");
        }
      }
    } catch (error) {
      setMessage("error", error.message);
      if (jobRunning) {
        pollTimer = window.setTimeout(refreshJob, 1500);
      }
    }
  }

  async function startJob(kind) {
    const data = await api(`/api/${kind}`, { method: "POST" });
    if (!data.ok) {
      throw new Error("无法启动后台任务");
    }
    setJobRunning(true);
    elements.jobPanel.classList.remove("hidden");
    await refreshJob();
  }

  async function withBusy(task) {
    if (actionBusy || jobRunning) {
      return;
    }
    actionBusy = true;
    updateButtons();
    setMessage("", "");
    try {
      await task();
    } catch (error) {
      setMessage("error", error?.message || "操作失败");
    } finally {
      actionBusy = false;
      updateButtons();
    }
  }

  async function handleSave() {
    await withBusy(async () => {
      await saveConfig();
      setMessage("success", "配置已保存到本机 .env。可以继续测试通知或一键部署。");
    });
  }

  async function handleTest() {
    await withBusy(async () => {
      await saveConfig();
      await startJob("test");
    });
  }

  async function handleDeploy() {
    await withBusy(async () => {
      await saveConfig();
      await startJob("deploy");
    });
  }

  elements.provider.addEventListener("change", updateEmailProviderView);
  elements.emailAddress.addEventListener("input", updateEmailProviderView);
  elements.emailCustomSecurity.addEventListener("change", () => {
    const security = elements.emailCustomSecurity.value;
    const port = elements.emailCustomPort.value.trim();
    if (!port || port === "465" || port === "587") {
      elements.emailCustomPort.value = security === "starttls" ? "587" : "465";
    }
  });

  for (const toggle of Object.values(channelToggles)) {
    toggle.addEventListener("change", updateChannelVisibility);
  }

  $("reveal-email-secret").addEventListener("click", () => {
    const visible = elements.emailAuth.type === "text";
    elements.emailAuth.type = visible ? "password" : "text";
    $("reveal-email-secret").setAttribute("aria-pressed", String(!visible));
  });

  elements.saveButton.addEventListener("click", handleSave);
  elements.testButton.addEventListener("click", handleTest);
  elements.deployButton.addEventListener("click", handleDeploy);
  elements.form.addEventListener("submit", (event) => {
    event.preventDefault();
  });

  populateProviders();
  applyInitialValues();
  updateButtons();
  refreshJob();
})();
