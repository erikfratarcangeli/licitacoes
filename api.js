'use strict';
// Conversa com o banco: login, renovação da sessão, leitura e gravação. Nenhuma biblioteca de fora.
const api = (() => {
  const B = window.BF, GUARDA = 'bf.sessao';
  // vez muda a cada entrada ou saída: resposta pedida por uma sessão nunca é entregue a outra, nem depois de sair
  let sessao = null, renovando = null, vez = 0, aoSair = () => {}, aoTrocar = () => {};
  const guardada = () => { try { return JSON.parse(localStorage.getItem(GUARDA)); } catch { return null; } };
  sessao = guardada();
  const guardar = s => { sessao = s; try { s ? localStorage.setItem(GUARDA, JSON.stringify(s)) : localStorage.removeItem(GUARDA); } catch { /* navegador sem armazenamento: vale só nesta aba */ } };
  const abrir = s => { vez++; guardar(s); };
  // A sessão caiu nesta aba. Só apaga a guarda comum se ela ainda for a mesma: outra aba pode ter uma sessão boa
  const derrubar = () => { const g = guardada(); vez++; if (!g || g.refresh_token === sessao?.refresh_token) guardar(null); else sessao = null; aoSair(); };
  window.addEventListener('storage', e => {
    if (e.key !== GUARDA && e.key !== null) return; const g = guardada();
    if (g && sessao && g.id === sessao.id) { sessao = g; return; }
    if (!g && !sessao) return; vez++; sessao = g; aoSair(); if (g) aoTrocar();
  });
  class Erro extends Error { constructor(m, status, codigo) { super(m); this.status = status; this.codigo = codigo; } }
  async function chamar(caminho, { metodo = 'GET', corpo, cab = {}, token = sessao?.access_token, livre = false, espera = 40000 } = {}) {
    let r;
    try {
      r = await fetch(B.url + caminho, { method: metodo, cache: 'no-store', headers: { apikey: B.chave, ...(corpo !== undefined && { 'Content-Type': 'application/json' }), ...(!livre && token && { Authorization: 'Bearer ' + token }), ...cab }, body: corpo === undefined ? undefined : JSON.stringify(corpo), signal: AbortSignal.timeout(espera) });
    } catch { throw new Erro('Sem conexão com o sistema. Confira a internet e tente de novo.', 0); }
    let t; try { t = await r.text(); } catch { throw new Erro('Sem conexão com o sistema. Confira a internet e tente de novo.', 0); } let j = null; try { j = t ? JSON.parse(t) : null; } catch { j = null; }
    if (!r.ok) throw new Erro((j && (j.message || j.msg || j.error_description || j.error)) || 'O sistema respondeu com erro ' + r.status, r.status, (j && (j.error_code || j.code)) || 'servidor');
    return { dados: j, total: Number((r.headers.get('content-range') || '').split('/')[1]) || 0 };
  }
  const montar = d => ({ access_token: d.access_token, refresh_token: d.refresh_token, vence: Date.now() + (d.expires_in || 3600) * 1000, id: d.user?.id, email: d.user?.email });
  const receber = d => abrir(montar(d));
  const renovacao = s => chamar('/auth/v1/token?grant_type=refresh_token', { metodo: 'POST', corpo: { refresh_token: s.refresh_token }, livre: true }).then(r => ({ id: s.id, email: s.email, ...montar(r.dados) }));
  // Uma renovação por vez, contando todas as abas: duas ao mesmo tempo invalidariam a sessão
  // Aba congelada com a trava na mão não prende as outras: depois de 4 segundos segue sem ela
  const comTrava = async f => { let dentro = false; const c = new AbortController(), t = setTimeout(() => c.abort(), 4000);
    try { return navigator.locks ? await navigator.locks.request('bf.renova', { signal: c.signal }, () => { dentro = true; clearTimeout(t); return f(); }) : await f(); } catch (e) { if (dentro || e.name !== 'AbortError') throw e; return f(); } finally { clearTimeout(t); } };
  async function valida() {
    if (!sessao) throw new Erro('Entre de novo para continuar.', 401);
    if (sessao.vence - Date.now() > 60000) return; const v = vez, antes = sessao;
    renovando ??= comTrava(async () => {
      const g = guardada(); if (g && g.id === sessao?.id && g.vence - Date.now() > 60000) return g;
      if (!sessao) return null; return renovacao(sessao);
    }).then(n => { if (n && v === vez && sessao === antes) guardar(n); return n; }).finally(() => { renovando = null; });
    try { await renovando; } catch (e) {
      // Outra aba pode ter renovado neste instante: relê antes de dar a sessão por perdida
      if (v === vez && e.status >= 400 && e.status < 500) { await new Promise(r => setTimeout(r, 1500)); const g = guardada(); if (v === vez && g && g.id === sessao?.id && g.vence - Date.now() > 60000) { sessao = g; return; } }
      if (v === vez && e.status >= 400 && e.status < 500 && e.status !== 429) { derrubar(); throw new Erro('', 401); } throw v === vez || e.status < 500 ? e : mudou(); }
    if (v !== vez) throw mudou();
  }
  // Relógio do computador atrasado: o servidor pode dar por vencido o que aqui parecia valer
  async function encerrar(x) { const f = t => chamar('/auth/v1/logout?scope=local', { metodo: 'POST', token: t, espera: 15000 }); try { await f(x.access_token); } catch (e) { if (e.status !== 401 && e.status !== 403) throw e; await f((await renovacao(x)).access_token); } }
  const mudou = () => new Erro('', 0, 'SESSAO_MUDOU');
  async function banco(caminho, op) {
    const v = vez; await valida(); if (v !== vez) throw mudou();
    try { const r = await chamar('/rest/v1/' + caminho, op); if (v !== vez) throw mudou(); return r; } catch (e) { if (v !== vez) throw mudou(); if (e.status === 401) derrubar(); throw e; }
  }
  const consulta = p => Object.entries(p).filter(([, v]) => v !== undefined && v !== null && v !== '').flatMap(([k, v]) => (Array.isArray(v) ? v : [v]).map(x => encodeURIComponent(k) + '=' + encodeURIComponent(x))).join('&');
  return {
    Erro, get sessao() { return sessao; }, set aoSair(f) { aoSair = f; }, set aoTrocar(f) { aoTrocar = f; },
    entrar: async (email, password) => receber((await chamar('/auth/v1/token?grant_type=password', { metodo: 'POST', corpo: { email, password }, livre: true })).dados),
    cadastrar: async (nome, email, password) => { const { dados } = await chamar('/auth/v1/signup?redirect_to=' + encodeURIComponent(location.origin + location.pathname), { metodo: 'POST', corpo: { email, password, data: { nome } }, livre: true }); if (dados?.access_token) receber(dados); return !!dados?.access_token; },
    // A resposta é a mesma com ou sem conta, e também quando o servidor limita os pedidos
    async recuperar(email) { try { await chamar('/auth/v1/recover?redirect_to=' + encodeURIComponent(location.origin + location.pathname), { metodo: 'POST', corpo: { email }, livre: true }); } catch (e) { if (!(e.status >= 400 && e.status < 500)) throw e; } },
    // Com sessão vinda do e-mail, ela só passa a valer depois que a senha nova for aceita
    async novaSenha(password, vinda) { if (!vinda) await valida(); const r = await chamar('/auth/v1/user', { metodo: 'PUT', corpo: { password }, token: (vinda || sessao).access_token }); if (vinda) abrir(vinda); return r; },
    // Quem já entrou precisa repetir a senha atual: computador destravado não basta para tomar a conta
    async trocarSenha(atual, nova) { const s = sessao, v = vez, n = montar((await chamar('/auth/v1/token?grant_type=password', { metodo: 'POST', corpo: { email: s.email, password: atual }, livre: true })).dados); let ok = false; try { await chamar('/auth/v1/user', { metodo: 'PUT', corpo: { password: nova }, token: n.access_token }); ok = v === vez; if (ok) guardar(n); } finally { encerrar(ok ? s : n).catch(() => {}); } },
    // Volta do e-mail de confirmação ou de senha. Sai do endereço na hora e nada é guardado: a tela mostra de quem é a conta e a pessoa confirma
    async doEmail() {
      const h = new URLSearchParams(location.hash.slice(1)); if (!h.has('access_token') && !h.has('error_description')) return null;
      history.replaceState(null, '', location.pathname + location.search); if (h.has('error_description')) return { erro: true };
      try { const u = (await chamar('/auth/v1/user', { token: h.get('access_token') })).dados; if (!u?.id || !u.email) return { erro: true }; return { tipo: h.get('type'), email: u.email, sessao: { ...montar({ access_token: h.get('access_token'), refresh_token: h.get('refresh_token'), expires_in: Number(h.get('expires_in')) || 3600 }), id: u.id, email: u.email } }; }
      catch (e) { if (e.status >= 400 && e.status < 500) return { erro: true }; throw e; }
    },
    aceitar: abrir,
    // Primeiro limpa este aparelho; o servidor é avisado em seguida, renovando antes se a sessão já tinha vencido
    async sair() {
      const s = sessao, r = renovando; abrir(null); aoSair(); if (!s) return;
      try { let x = r ? await r.catch(() => null) || s : s; if (x.vence - Date.now() < 5000) x = await renovacao(x); await encerrar(x); } catch { /* este aparelho já saiu */ }
    },
    ler: async (tabela, p = {}) => (await banco(tabela + '?' + consulta(p))).dados,
    pagina: (tabela, p, de, ate) => banco(tabela + '?' + consulta(p), { cab: { Prefer: 'count=exact', 'Range-Unit': 'items', Range: `${de}-${ate}` } }),
    // O banco devolve até 1000 linhas por vez: busca o resto em vez de cortar calado
    async tudo(tabela, p) { const L = []; for (let i = 0; i < 20000; i += 1000) { const r = await this.pagina(tabela, p, i, i + 999); L.push(...(r.dados || [])); if (L.length >= r.total || !r.dados?.length) break; } return L; },
    contar: async (tabela, p = {}) => (await banco(tabela + '?' + consulta({ select: 'id', ...p }), { metodo: 'HEAD', cab: { Prefer: 'count=exact', Range: '0-0' } })).total,
    criar: async (tabela, corpo) => (await banco(tabela, { metodo: 'POST', corpo, cab: { Prefer: 'return=representation' } })).dados?.[0],
    trocar: async (tabela, corpo, chave) => (await banco(tabela + '?on_conflict=' + chave, { metodo: 'POST', corpo, cab: { Prefer: 'return=representation,resolution=merge-duplicates' } })).dados?.[0],
    // Nenhuma linha alterada quer dizer que as regras do banco recusaram: nunca passa por sucesso
    async mudar(tabela, p, corpo) { const d = (await banco(tabela + '?' + consulta(p), { metodo: 'PATCH', corpo, cab: { Prefer: 'return=representation' } })).dados; if (!d?.length) throw new Erro('Você não tem permissão para fazer essa mudança.', 403); return d[0]; },
    async tirar(tabela, p) { const d = (await banco(tabela + '?' + consulta(p), { metodo: 'DELETE', cab: { Prefer: 'return=representation' } })).dados; if (!d?.length) throw new Erro('Você não tem permissão para fazer essa mudança.', 403); },
    chamar: async (funcao, corpo = {}) => (await banco('rpc/' + funcao, { metodo: 'POST', corpo })).dados,
  };
})();
