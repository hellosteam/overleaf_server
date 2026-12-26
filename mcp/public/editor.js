// Overleaf CE 6.4.1 renders the toolbar after the editor boots and replaces it
// when changing views. Keep the dialog outside React's tree.
(() => {
  'use strict'
  const meta = key => document.head.querySelector(`meta[name="ol-${key}"]`)?.content
  const projectId = meta('project_id')
  const root = document.querySelector('#ide-root')
  if (!root || !/^[a-f\d]{24}$/i.test(projectId) || document.getElementById('ol-mcp-open')) return

  const api = `/project/${projectId}/mcp/tokens`
  const tokenLimit = 20
  const endpoint = `${location.origin}/mcp/${projectId}`
  const server = `overleaf-${projectId.slice(-12)}`
  const clients = {
    codex: { label: 'Codex', path: '~/.codex/config.toml', hint: '将配置追加到用户配置文件，保存后重新加载 Codex。' },
    cursor: { label: 'Cursor', path: '~/.cursor/mcp.json', hint: '将服务合并到 mcpServers，保存后在 Cursor 的 MCP 设置中启用。' },
    claude: { label: 'Claude Code', path: '.mcp.json', hint: '在本地工作区根目录合并 mcpServers，重新打开 Claude Code 并批准连接。' },
    desktop: { label: 'Claude Desktop', path: 'claude_desktop_config.json', hint: '需要 Node.js 和 npx。首次使用会下载 mcp-remote 作为本机桥接。请在开发者设置中编辑配置，然后重启 Claude Desktop。' },
  }
  const permissions = {
    project_list_files: '查看项目目录',
    project_read_file: '读取文本文件',
    project_load_file: '加载图片、PDF 等文件',
    project_download_file: '下载项目文件',
    project_create_file: '新建文本文件',
    project_write_file: '修改已有文本文件',
    project_create_folder: '新建文件夹',
    project_rename_file: '重命名文件',
    project_rename_folder: '重命名文件夹',
    project_delete_file: '删除文件',
    project_delete_folder: '递归删除文件夹',
    project_upload_file: '上传小文件',
    project_begin_upload: '开始大文件上传',
    project_upload_chunk: '分块上传',
    project_complete_upload: '完成上传',
    project_cancel_upload: '取消上传',
    project_set_main_file: '设置主文件',
    project_compile_pdf: '编译 PDF',
    project_get_compile_status: '查看编译状态',
    project_get_compile_log: '查看编译日志及报错',
    project_download_pdf: '下载编译后的 PDF',
  }

  function configuration(client, token) {
    const authorization = `Bearer ${token}`
    if (client === 'codex') {
      return [
        `[mcp_servers.${server}]`,
        `url = ${JSON.stringify(endpoint)}`,
        `http_headers = { Authorization = ${JSON.stringify(authorization)} }`,
        'tool_timeout_sec = 180',
      ].join('\n')
    }
    if (client === 'desktop') {
      // Keep the credential out of process arguments. The bridge expands the
      // environment variable when it builds the HTTP Authorization header.
      const bridge = {
        command: 'npx',
        args: [
          '-y', 'mcp-remote@0.19.1', endpoint, '--transport', 'http-only',
          '--header', 'Authorization:${OVERLEAF_AUTH}', '--no-oauth',
        ],
        env: { OVERLEAF_AUTH: authorization },
      }
      return JSON.stringify({ mcpServers: { [server]: bridge } }, null, 2)
    }
    const config = client === 'claude' ? { type: 'http' } : {}
    config.url = endpoint
    config.headers = { Authorization: authorization }
    return JSON.stringify({ mcpServers: { [server]: config } }, null, 2)
  }

  async function request(method, id = '', body) {
    const response = await fetch(id ? `${api}/${encodeURIComponent(id)}` : api, {
      method,
      cache: 'no-store',
      credentials: 'same-origin',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'X-Csrf-Token': meta('csrfToken'),
      },
      body: JSON.stringify(body),
    })
    if (response.redirected || response.status === 401) throw new Error('登录已过期，请刷新页面并重新登录。')
    if (response.status === 403) throw new Error('只有项目所有者可以管理 MCP 令牌。')
    if (!response.ok) {
      const data = await response.json().catch(() => null)
      throw new Error(data?.error || `操作失败（HTTP ${response.status}），请重试。`)
    }
    if (response.status !== 204) return response.json()
  }

  const expiryFields = `
    <label>有效期
      <select name="expiry">
        <option value="7">7 天</option>
        <option value="30">30 天</option>
        <option value="90" selected>90 天</option>
        <option value="365">365 天</option>
        <option value="days">自定义天数</option>
        <option value="custom">指定到期时间</option>
        <option value="never">永不过期</option>
      </select>
    </label>
    <label class="mcp-extra" hidden>有效天数（从现在算起）
      <input type="number" name="expiresInDays" min="1" step="1" required disabled>
    </label>
    <label class="mcp-extra" hidden>到期时间（本地时间）
      <input type="datetime-local" name="expiresAt" max="9999-12-31T23:59" required disabled>
    </label>
    <p class="mcp-extra" role="status" hidden>令牌不会自动过期，停用时请手动撤销。</p>`

  function localMinute(date) {
    return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
  }

  function setupExpiry(form, token) {
    const { expiry, expiresAt, expiresInDays } = form.elements
    if (token) {
      expiry.value = token.expiresAt ? 'custom' : 'never'
      if (token.expiresAt) expiresAt.value = localMinute(new Date(token.expiresAt))
    }
    expiry.onchange = () => {
      expiresAt.disabled = expiresAt.parentElement.hidden = expiry.value !== 'custom'
      expiresInDays.disabled = expiresInDays.parentElement.hidden = expiry.value !== 'days'
      form.querySelector('p.mcp-extra').hidden = expiry.value !== 'never'
      expiresAt.min = localMinute(new Date())
    }
    expiresAt.oninput = () => expiresAt.setCustomValidity('')
    expiresInDays.oninput = () => expiresInDays.setCustomValidity('')
    expiry.onchange()
    return () => {
      if (expiry.value === 'never') return { expiresAt: null }
      if (expiry.value === 'custom') {
        // The control displays minutes. Preserve seconds when saving an unchanged value.
        const original = token?.expiresAt && new Date(token.expiresAt)
        const date = original && localMinute(original) === expiresAt.value ? original : new Date(expiresAt.value)
        if (!(date > new Date()) || localMinute(date) !== expiresAt.value) {
          expiresAt.setCustomValidity('请填写有效的未来日期和时间。')
          expiresAt.reportValidity()
          return null
        }
        return { expiresAt: date.toISOString() }
      }
      const days = expiry.value === 'days' ? expiresInDays.valueAsNumber : Number(expiry.value)
      if (!Number.isInteger(days) || days < 1 || Date.now() + days * 86400000 >= Date.UTC(10000, 0)) {
        expiresInDays.setCustomValidity('请输入正整数，到期年份不能超过 9999 年。')
        expiresInDays.reportValidity()
        return null
      }
      return { expiresInDays: days }
    }
  }

  const plug = `<svg aria-hidden="true" viewBox="0 0 24 24" width="20" height="20"
    fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M9 3v5m6-5v5M5 8h14m-12 0v4a5 5 0 0 0 10 0V8m-5 9v4"/>
  </svg>`

  const wrapper = document.createElement('div')
  wrapper.className = 'ide-redesign-toolbar-button-container'
  wrapper.innerHTML = `
    <button type="button" id="ol-mcp-open" aria-haspopup="dialog" title="MCP 配置"
      class="btn btn-ghost btn-sm d-inline-grid ide-redesign-toolbar-button-subdued">
      <span class="button-content">${plug}<span>MCP</span></span>
    </button>`
  const trigger = wrapper.querySelector('button')
  trigger.addEventListener('click', openSettings)

  let history
  function mount() {
    if (history?.isConnected && wrapper.nextElementSibling === history) return
    const actions = root.querySelector('.ide-redesign-toolbar-actions')
    const icon = Array.from(actions?.querySelectorAll('.material-symbols') || [])
      .find(el => el.textContent.trim() === 'history')
    history = icon?.closest('.ide-redesign-toolbar-button-container')
    if (history) history.before(wrapper)
    else wrapper.remove()
  }
  mount()
  new MutationObserver(mount).observe(root, { childList: true, subtree: true })

  function openSettings() {
    const dialog = document.createElement('dialog')
    dialog.id = 'ol-mcp'
    dialog.className = 'mp-no-track mp-sensitive'
    dialog.lang = 'zh-CN'
    dialog.setAttribute('aria-labelledby', 'ol-mcp-title')
    dialog.innerHTML = `
      <header>
        <h2 id="ol-mcp-title">${plug} MCP 配置</h2>
        <button class="mcp-close" aria-label="关闭" title="关闭">
          <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
            <path d="M3 3l12 12m0-12L3 15" stroke="currentColor" stroke-width="1.8"/>
          </svg>
        </button>
      </header>
      <div class="mcp-body">
        <div class="mcp-scope">仅授权当前项目 <strong></strong></div>
        <div role="tablist" aria-label="选择 MCP 客户端">
          ${Object.entries(clients).map(([id, { label }]) =>
            `<button role="tab" id="ol-mcp-${id}" data-client="${id}" aria-controls="ol-mcp-panel">${label}</button>`
          ).join('')}
        </div>
        <section role="tabpanel" id="ol-mcp-panel" tabindex="0">
          <div class="mcp-preview">
            <div class="mcp-bar">
              <code></code>
              <button class="mcp-reveal" hidden>显示令牌</button>
            </div>
            <pre aria-label="MCP 配置预览" translate="no" tabindex="0"></pre>
          </div>
          <p class="mcp-hint"></p>
        </section>
        <details class="mcp-access">
          <summary>${Object.keys(permissions).length} 个工具，可读写、删除文件，编译和下载 PDF</summary>
          <div tabindex="0" role="region" aria-label="工具权限">
            <table>
              <thead><tr><th>功能</th><th>MCP 工具</th><th>权限</th></tr></thead>
              <tbody>${Object.entries(permissions).map(([tool, label]) => `
                <tr><td>${label}</td><td><code>${tool}</code></td>
                <td><span aria-hidden="true">✓</span><span class="visually-hidden">允许</span></td></tr>`
              ).join('')}</tbody>
            </table>
          </div>
        </details>
        <form class="mcp-create">
          <label>令牌名称<input id="ol-mcp-name" type="text" name="name" maxlength="64" required autocomplete="off"></label>
          ${expiryFields}
          <button class="mcp-primary" type="submit" disabled>创建令牌</button>
        </form>
        <div class="mcp-generated" hidden>
          <p>令牌「<strong></strong>」仅本次可见。请先保存配置，切勿提交到 Git。</p>
          <button class="mcp-another">再创建一个令牌</button>
          <button class="mcp-primary">复制配置</button>
        </div>
        <p class="mcp-limit" hidden>已达令牌上限。请在「管理令牌」中撤销不再使用的令牌后再创建。</p>
        <p class="mcp-status" role="status"></p>
        <details class="mcp-tokens" hidden>
          <summary></summary>
          <ul></ul>
        </details>
      </div>`

    const el = selector => dialog.querySelector(selector)
    const tabs = [...dialog.querySelectorAll('[role=tab]')]
    const form = el('.mcp-create')
    const name = el('#ol-mcp-name')
    const readExpiry = setupExpiry(form)
    const code = el('pre')
    const reveal = el('.mcp-reveal')
    const create = form.querySelector('button')
    const another = el('.mcp-another')
    const copy = el('.mcp-generated .mcp-primary')
    const status = el('.mcp-status')
    el('.mcp-scope strong').textContent = meta('projectName') || projectId
    let selected = 'codex'
    let tokens = []
    let fresh
    let copied = false
    let visible = false
    let busy = false

    function preview() {
      code.textContent = configuration(selected, !fresh ? '<TOKEN>' : visible ? fresh.token : '••••••••••••')
      reveal.textContent = visible ? '隐藏令牌' : '显示令牌'
      reveal.hidden = !fresh
      form.hidden = !!fresh
      el('.mcp-generated').hidden = !fresh
    }

    function suggestName() {
      if (name.value && name.value !== name.defaultValue) return
      const base = clients[selected].label
      let label = base
      let number = 1
      while (tokens.some(t => t.name === label)) label = `${base} ${++number}`
      name.value = name.defaultValue = label
    }

    function startAnother() {
      fresh = null
      copied = false
      visible = false
      form.reset()
      form.elements.expiry.onchange()
      suggestName()
      status.textContent = ''
      status.classList.remove('mcp-error')
      preview()
    }

    function select(tab) {
      selected = tab.dataset.client
      const client = clients[selected]
      suggestName()
      for (const item of tabs) {
        item.setAttribute('aria-selected', String(item === tab))
        item.tabIndex = item === tab ? 0 : -1
      }
      el('[role=tabpanel]').setAttribute('aria-labelledby', tab.id)
      el('.mcp-bar code').textContent = client.path
      el('.mcp-hint').textContent = client.hint
      visible = false
      copy.textContent = '复制配置'
      if (fresh) status.textContent = ''
      preview()
    }

    function editExpiry(item, token, edit) {
      el('.mcp-edit')?.remove()
      const editor = document.createElement('form')
      editor.className = 'mcp-edit'
      editor.setAttribute('aria-label', `修改 ${token.name} 的有效期`)
      editor.innerHTML = `${expiryFields}
        <div><button type="button">取消</button>
        <button type="submit" class="mcp-primary">保存</button></div>`
      const readValue = setupExpiry(editor, token)
      editor.querySelector('[type=button]').onclick = () => {
        editor.remove()
        edit.focus()
      }
      editor.onsubmit = event => {
        event.preventDefault()
        const payload = readValue()
        if (!payload) return
        run(async () => {
          const updated = await request('PATCH', token.id, payload)
          token.expiresAt = updated.expiresAt
          renderTokens()
          status.textContent = '有效期已更新，客户端配置保持不变。'
          el(`[data-edit="${token.id}"]`)?.focus()
        })
      }
      item.append(editor)
      editor.elements.expiry.focus()
    }

    function renderTokens() {
      const list = el('.mcp-tokens ul')
      list.replaceChildren()
      el('.mcp-tokens').hidden = !tokens.length
      el('.mcp-tokens summary').textContent = `管理令牌（${tokens.length} 枚有效，最多 ${tokenLimit} 枚）`
      const full = tokens.length >= tokenLimit
      create.disabled = another.disabled = full
      el('.mcp-limit').hidden = !full
      if (!fresh) suggestName()
      for (const token of tokens) {
        const item = document.createElement('li')
        const text = document.createElement('div')
        const expiry = document.createElement('small')
        const actions = document.createElement('div')
        const edit = document.createElement('button')
        const revoke = document.createElement('button')
        const date = value => new Date(value).toLocaleString('zh-CN')
        text.textContent = token.name
        expiry.textContent = `创建于 ${date(token.createdAt)}` +
          (token.expiresAt ? ` · 到期于 ${date(token.expiresAt)}` : ' · 永不过期')
        text.append(expiry)
        edit.textContent = '修改有效期'
        edit.dataset.edit = token.id
        edit.setAttribute('aria-label', `修改有效期 · ${token.name}`)
        edit.onclick = () => editExpiry(item, token, edit)
        revoke.className = 'mcp-revoke'
        revoke.textContent = '撤销'
        revoke.setAttribute('aria-label', `撤销令牌 ${token.name}`)
        revoke.onclick = () => {
          if (!window.confirm(`撤销“${token.name}”？使用这枚令牌的客户端将无法再访问此项目。`)) return
          run(async () => {
            await request('DELETE', token.id)
            tokens = tokens.filter(t => t.id !== token.id)
            if (token.id === fresh?.id) startAnother()
            renderTokens()
            status.textContent = '已撤销令牌。'
          })
        }
        actions.append(edit, revoke)
        item.append(text, actions)
        list.append(item)
      }
    }

    async function run(action) {
      if (busy) return
      busy = true
      status.textContent = ''
      status.classList.remove('mcp-error')
      dialog.setAttribute('aria-busy', 'true')
      try {
        await action()
      } catch (error) {
        status.textContent = error instanceof TypeError ? '无法连接到 Overleaf，请检查网络后重试。' : error.message
        status.classList.add('mcp-error')
      } finally {
        busy = false
        dialog.removeAttribute('aria-busy')
      }
    }

    const close = () => dialog.close()
    el('.mcp-close').onclick = close
    window.addEventListener('pagehide', close, { once: true })
    dialog.onclose = () => {
      window.removeEventListener('pagehide', close)
      fresh = null
      code.textContent = ''
      dialog.remove()
      trigger.focus()
    }
    tabs.forEach((tab, index) => {
      tab.onclick = () => select(tab)
      tab.onkeydown = event => {
        const positions = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: tabs.length - 1 }
        if (!Object.hasOwn(positions, event.key)) return
        event.preventDefault()
        const target = tabs[(positions[event.key] + tabs.length) % tabs.length]
        select(target)
        target.focus()
      }
    })
    form.onsubmit = event => {
      event.preventDefault()
      if (fresh || create.disabled) return
      if (!name.value.trim()) {
        status.textContent = '请输入令牌名称。'
        name.focus()
        return
      }
      const expiry = readExpiry()
      if (!expiry) return
      run(async () => {
        const token = await request('POST', '', { name: name.value.trim(), ...expiry })
        if (!dialog.open) return
        const { id, name: label, createdAt, expiresAt } = token
        tokens.unshift({ id, name: label, createdAt, expiresAt })
        fresh = token
        el('.mcp-generated strong').textContent = label
        copy.textContent = '复制配置'
        preview()
        renderTokens()
        copy.focus()
      })
    }
    reveal.onclick = () => {
      visible = !visible
      preview()
    }
    another.onclick = () => {
      if (busy || !fresh) return
      if (!copied && !window.confirm('请先保存当前配置。继续后，这枚令牌仍然有效，但无法再次查看密钥。确定继续吗？')) return
      startAnother()
      name.select()
    }
    copy.onclick = async () => {
      const token = fresh
      const client = selected
      const stillCurrent = () => dialog.open && token === fresh && client === selected
      try {
        await navigator.clipboard.writeText(configuration(client, token.token))
        if (!stillCurrent()) return
        copied = true
        copy.textContent = '已复制'
        status.classList.remove('mcp-error')
        status.textContent = `已复制 ${clients[selected].label} 配置，含完整令牌。`
      } catch {
        if (!stillCurrent()) return
        visible = true
        preview()
        code.focus()
        window.getSelection()?.selectAllChildren(code)
        status.textContent = '浏览器未允许访问剪贴板。已选中完整配置，请手动复制。'
      }
    }

    select(tabs[0])
    document.body.append(dialog)
    dialog.showModal()
    tabs[0].focus()
    run(async () => {
      status.textContent = '正在检查权限…'
      const result = await request('GET')
      if (!result.canManage) throw new Error('只有项目所有者可以管理 MCP 令牌。')
      tokens = result.tokens
      renderTokens()
      status.textContent = ''
    })
  }
})()
