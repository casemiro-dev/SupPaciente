/* ==========================================================================
   Teleflow / SupPaciente • v7.0 (Auditoria + correções solicitadas)

   PRINCIPAIS MUDANÇAS vs. v6.3:
   • Senhas e firebaseConfig voltaram para dentro do próprio código
     (script.js / index.html). Não há mais config.local.js nem .gitignore.
   • Operador pode EDITAR um caso mesmo após o monitor assumi-lo. A edição
     só atualiza título/descrição/direcionamento (NUNCA reverte status ou
     monitorAtendente), então o card permanece visível para ambos.
   • Edição abre em um MODAL próprio (modal-editar-caso), não na aba de
     criação de caso.
   • Qualquer monitor pode finalizar um caso "Em Verificação", mesmo que
     outro monitor o tenha assumido (evita travar a fila se o monitor
     original saiu).
   • Card fechado: descrição volta a fluir em linha corrida (estilo antigo),
     com 3 linhas via line-clamp. Modal aberto continua exibindo quebras.
   • CONSUMO DE BANCO: deixou de baixar a árvore inteira a cada mudança.
     Agora usa listeners por coleção + onChildAdded/Changed/Removed para
     'casos' (a maior coleção), com limitToLast(300). Render é debounced.
   • Removido código morto: sincronizarStorage, caso-id-edicao, helpers
     não usados.
   ========================================================================== */

"use strict";
console.log("Teleflow v7.0 • Correções aplicadas (edição+conclusão+layout+economia banco)");

// --------------------------------------------------------------------------
// HELPERS DE SEGURANÇA (anti-XSS)
// --------------------------------------------------------------------------
function escapeHtml(v) {
  if (v === null || v === undefined) return "";
  return String(v)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
function nl2br(v)        { return escapeHtml(v).replace(/\n/g, "<br>"); }
function inlineTexto(v)  { return escapeHtml(v).replace(/\s+/g, " ").trim(); }
function sanitizarHtmlAviso(html) {
  const template = document.createElement("template");
  template.innerHTML = String(html || "");
  const permitidas = new Set(["B", "STRONG", "I", "EM", "U", "S", "BR", "SPAN", "FONT", "DIV", "P"]);
  const corValida = valor => /^#[0-9a-f]{3,8}$/i.test(String(valor || ""));
  const limpar = parent => Array.from(parent.childNodes).forEach(node => {
    if (node.nodeType === Node.COMMENT_NODE) { node.remove(); return; }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    if (!permitidas.has(node.tagName)) {
      while (node.firstChild) parent.insertBefore(node.firstChild, node);
      node.remove();
      return;
    }
    const cor = node.tagName === "FONT" ? node.getAttribute("color") : node.style?.color;
    Array.from(node.attributes).forEach(attr => node.removeAttribute(attr.name));
    if (corValida(cor)) node.setAttribute("style", `color:${cor}`);
    limpar(node);
  });
  limpar(template.content);
  return template.innerHTML.trim();
}
function htmlMensagemAviso(valor) {
  const texto = String(valor || "");
  const possuiFormatacao = /<\s*(b|strong|i|em|u|s|span|font|br|div|p)(\s|>)/i.test(texto);
  return sanitizarHtmlAviso(possuiFormatacao ? texto : escapeHtml(texto).replace(/\n/g, "<br>"));
}
window.formatarAvisoMonitor = function (comando) {
  document.getElementById("monitor-aviso-mensagem")?.focus();
  document.execCommand(comando, false, null);
};
window.formatarCorAvisoMonitor = function (cor) {
  document.getElementById("monitor-aviso-mensagem")?.focus();
  document.execCommand("foreColor", false, cor);
};
window.escapeHtml = escapeHtml;

window.alternarVisibilidadeSenha = function (inputId, botao) {
  const input = document.getElementById(inputId);
  if (!input) return;
  const oculto = input.type === "password";
  input.type = oculto ? "text" : "password";
  const icone = botao.querySelector("i");
  icone.classList.toggle("fa-eye", !oculto);
  icone.classList.toggle("fa-eye-slash", oculto);
  botao.setAttribute("aria-label", oculto ? "Ocultar senha" : "Mostrar senha");
};

function autoResizeTextarea(el) {
  if (!el) return;
  el.style.height = "auto";
  el.style.height = el.scrollHeight + "px";
}

function getPrioridadeInfo(timestamp, status) {
  if (status === "Concluído") return { nivel: 0, label: "", classe: "" };
  const diffDias = (Date.now() - timestamp) / (1000 * 60 * 60 * 24);
  if (diffDias >= 3) return { nivel: 3, label: "Crítico", classe: "priority-critical" };
  if (diffDias >= 2) return { nivel: 2, label: "Urgente", classe: "priority-danger" };
  if (diffDias >= 1) return { nivel: 1, label: "Atenção", classe: "priority-warning" };
  return { nivel: 0, label: "", classe: "" };
}

function formatTempoDecorrido(timestamp) {
  const diffMin = Math.floor((Date.now() - timestamp) / 60000);
  if (diffMin < 60) return diffMin + "m em aberto";
  const diffHoras = Math.floor(diffMin / 60);
  if (diffHoras < 24) return diffHoras + "h " + (diffMin % 60) + "m em aberto";
  const diffDias = Math.floor(diffHoras / 24);
  return diffDias + "d " + (diffHoras % 24) + "h em aberto";
}

function formatDataCriacao(timestamp) {
  return new Date(timestamp).toLocaleString("pt-BR", {
    day: "2-digit", month: "2-digit", year: "numeric",
    hour: "2-digit", minute: "2-digit",
  });
}

// --------------------------------------------------------------------------
// CONFIG
// --------------------------------------------------------------------------
const ADMIN_PASSWORD       = "casemiro2026";
const MONITOR_PASSWORD     = "monitor@123";
const RH_PASSWORD          = "rh2026"; // TODO: trocar pela senha real do setor de RH
const HEARTBEAT_INTERVALO  = 25_000;
const HEARTBEAT_EXPIRACAO  = 75_000;
const CHAVE_NOTIF_LIDAS    = "teleflow_notif_dismissed";
const CHAVE_AVISOS_MONITOR_LIDOS = "teleflow_avisos_mon_lidos";
const CHAVE_MURAL_VISUALIZACAO = "teleflow_mural_view";
const CASOS_LIMITE         = 300; // máximo de casos baixados (mais recentes)
const CHAT_RETENCAO_MS     = 120_000; // mantém a mensagem temporária por 2 min para permitir entrega
const COLUNAS_MURAL_PADRAO = [
  { id: "problemas_ativos", nome: "Problemas ativos", ordem: 0 },
  { id: "problemas_finalizados", nome: "Problemas finalizados", ordem: 1 },
  { id: "informativos_internos", nome: "Informativos internos", ordem: 2 },
  { id: "informacao_financeiro", nome: "Informação / Financeiro", ordem: 3 },
  { id: "retencao", nome: "Retenção", ordem: 4 },
  { id: "ocorrencias_semanais", nome: "Ocorrências semanais", ordem: 5 },
];

// --------------------------------------------------------------------------
// ESTADO
// --------------------------------------------------------------------------
const localDB = { casos: {}, alertas_pa: [], monitores_online: [], notificacoes: [], avisos_rh: [], avisos_monitor: [], mural_colunas: [], operadores_online: [], roteiros_rapidos: [] };
const controleTamanhoAntigo = { alertas: 0, notif: 0 };
let arquivoAberto = false;
let idCasoModalAberto = null;
let heartbeatTimer = null;
let chatListenerIniciado = false;
let chatTypingListenerIniciado = false;
let chatAberto = false;
let chatInicioSessao = Date.now();
let chatMensagens = [];
let chatNaoLidas = 0;
let chatMonitorSelecionado = "";
let chatContatoSelecionado = "";
let chatContatoNomeSelecionado = "";
let chatNaoLidasPorContato = {};
let chatAudioContext = null;
let chatDigitandoRemoto = [];
let chatDigitandoRef = null;
let chatDigitandoTimeout = null;
let chatDigitandoPublicacaoTimer = null;
let chatDigitandoExpiracaoTimer = null;
let chatDigitandoSessaoDisconnectId = "";
let chatUltimaAtividadePorContato = {};

// Fila de chamados do RH ainda não exibidos/confirmados pelo operador nesta aba.
const avisosRHJaNotificados = new Set();
let avisoRHModalAtualId = null;
let avisoMonitorModalAtualId = null;
let avisoMonitorEditandoId = null;
let operadorSelecionadoRHPa = null; // PA escolhida via clique no card (não digitação)
let muralColunasCarregado = false;

// Proteção: só permite escrita após o primeiro snapshot de cada coleção crítica.
let firebaseCarregado = false;
const filaPosCarga = [];

let operadorSessao = JSON.parse(sessionStorage.getItem("teleflow_op_session"))    || null;
let monitorSessao  = JSON.parse(sessionStorage.getItem("teleflow_mon_session"))   || null;
let adminSessao    = JSON.parse(sessionStorage.getItem("teleflow_admin_session")) || null;
let rhSessao       = JSON.parse(sessionStorage.getItem("teleflow_rh_session"))    || null;

// --------------------------------------------------------------------------
// RENDER COM DEBOUNCE (evita thrashing em rajadas do Firebase)
// --------------------------------------------------------------------------
let renderTimer = null;
function agendarRender() {
  if (renderTimer) return;
  renderTimer = setTimeout(() => {
    renderTimer = null;
    window.renderizarTudo();
    if (idCasoModalAberto) window.atualizarApenasTempoEStatusModal();
  }, 80);
}

// --------------------------------------------------------------------------
// SINCRONISMO FIREBASE — OTIMIZADO (per-collection + child events em 'casos')
// --------------------------------------------------------------------------
// ANTES: 1 listener onValue na RAIZ → cada mudança baixava a árvore inteira.
//        Era a causa principal dos 3+ GB/dia de download.
// AGORA: cada coleção tem seu listener. 'casos' usa child events + limit:
//        - download inicial = só os N casos mais recentes
//        - cada update subsequente = só o caso alterado (não a árvore toda)
// --------------------------------------------------------------------------
window.inicializarSincronismoFirebase = function () {
  if (!window.fbDB) return;

  if (!chatTypingListenerIniciado && window.fbOnValue) {
    chatTypingListenerIniciado = true;
    window.fbOnValue(window.fbRef(window.fbDB, "teleflow_sandbox/chat_digitando"), (snap) => {
      const registros = snap.val() || {};
      chatDigitandoRemoto = Object.values(registros).filter(item => item && item.autorId && item.destinatarioId && item.timestamp);
      renderizarStatusDigitandoChat();
    });
  }

  if (!chatListenerIniciado && window.fbOnChildAdded) {
    chatListenerIniciado = true;
    const chatRef = window.fbQuery(
      window.fbRef(window.fbDB, "teleflow_sandbox/chat_temporario"),
      window.fbOrderByChild("timestamp"),
      window.fbLimitToLast(80)
    );
    window.fbOnChildAdded(chatRef, (snap) => {
      const msg = snap.val();
      if (!msg || !msg.id || !msg.timestamp) return;
      const sessao = operadorSessao || monitorSessao;
      const destinoAtual = operadorSessao ? "operadores" : (monitorSessao ? "monitores" : "");
      const identidadeAtual = obterIdentidadeChat(sessao, operadorSessao ? "operador" : "monitor");
      const mensagemParaMim = msg.destino === "monitores"
        ? Boolean(monitorSessao && (msg.destinatarioId
          ? msg.destinatarioId === identidadeAtual
          : (!msg.destinatarioNome || msg.destinatarioNome === monitorSessao.nome)))
        : msg.destino === "operadores"
          ? Boolean(operadorSessao && (msg.destinatarioId
            ? msg.destinatarioId === identidadeAtual
            : (!msg.destinatarioNome || msg.destinatarioNome === operadorSessao.nome)))
          : false;
      if (msg.timestamp < chatInicioSessao - 2000 || !sessao || msg.destino !== destinoAtual || !mensagemParaMim) return;
      if (chatMensagens.some(m => m.id === msg.id)) return;
      chatMensagens.push(msg);
      chatMensagens = chatMensagens.slice(-80);
      const identidadeAutor = msg.autorId || msg.autor;
      chatUltimaAtividadePorContato[identidadeAutor] = msg.timestamp;
      if (identidadeAutor !== identidadeAtual) notificarNovaMensagemChat(msg);
      if (identidadeAutor !== identidadeAtual && chatContatoSelecionado !== identidadeAutor && chatContatoNomeSelecionado !== msg.autor) {
        chatNaoLidas++;
        chatNaoLidasPorContato[identidadeAutor] = (chatNaoLidasPorContato[identidadeAutor] || 0) + 1;
        atualizarBadgeChat();
        window.lancarToast(`Nova mensagem de ${msg.autor}.`, "info");
      }
      renderizarContatosChat();
      renderizarChat();
      setTimeout(() => { try { window.fbRemove(snap.ref); } catch (e) {} }, CHAT_RETENCAO_MS);
    });
  }

  // ---------- CASOS: listeners por filho + limite ----------
  const casosRef = window.fbQuery(
    window.fbRef(window.fbDB, "teleflow_sandbox/casos"),
    window.fbOrderByChild("timestamp"),
    window.fbLimitToLast(CASOS_LIMITE)
  );

  window.fbOnChildAdded(casosRef, (snap) => {
    const c = snap.val(); if (!c || !c.id) return;
    localDB.casos[c.id] = c;
    agendarRender();
  });
  window.fbOnChildChanged(casosRef, (snap) => {
    const c = snap.val(); if (!c || !c.id) return;
    localDB.casos[c.id] = c;
    agendarRender();
  });
  window.fbOnChildRemoved(casosRef, (snap) => {
    const id = snap.key || (snap.val() && snap.val().id);
    if (id) delete localDB.casos[id];
    agendarRender();
  });

  // ---------- COLEÇÕES PEQUENAS: onValue normal ----------
  window.fbOnValue(window.fbRef(window.fbDB, "teleflow_sandbox/alertas_pa"), (snap) => {
    const v = snap.val();
    // Usa a CHAVE do Firebase como id, nunca só o campo interno do objeto:
    // se um registro for corrompido por uma escrita parcial concorrente
    // (ex: atender x cancelar ao mesmo tempo), o botão "Finalizar" continua
    // funcionando porque o id nunca fica undefined.
    localDB.alertas_pa = v ? Object.entries(v).map(([key, val]) => ({ ...val, id: val.id || key })) : [];
    localDB.alertas_pa.sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));

    if (localDB.alertas_pa.length > controleTamanhoAntigo.alertas && monitorSessao) {
      const ultimo = localDB.alertas_pa[0];
      if (ultimo && ultimo.status === "Aguardando") {
        window.lancarNotificacaoVisualMonitor(
          `ALERTA CRÍTICO: PA ${ultimo.pa} (${ultimo.operador}) solicita suporte presencial!`
        );
        window.iniciarPiscaTitulo("🚨 Chamado na PA!");
      }
    }
    // Se não sobrou nenhum chamado presencial aguardando (foi assumido por
    // outro monitor, cancelado, etc.), encerra o piscar do título.
    if (monitorSessao && !localDB.alertas_pa.some(a => a.status === "Aguardando")) {
      window.pararPiscaTitulo();
    }
    controleTamanhoAntigo.alertas = localDB.alertas_pa.length;
    agendarRender();
  });

  window.fbOnValue(window.fbRef(window.fbDB, "teleflow_sandbox/monitores_online"), (snap) => {
    const v = snap.val();
    localDB.monitores_online = v ? Object.values(v) : [];
    agendarRender();
  });

  window.fbOnValue(window.fbRef(window.fbDB, "teleflow_sandbox/operadores_online"), (snap) => {
    const v = snap.val();
    localDB.operadores_online = v ? Object.values(v) : [];
    agendarRender();
  });

  window.fbOnValue(window.fbRef(window.fbDB, "teleflow_sandbox/roteiros_rapidos"), (snap) => {
    const v = snap.val();
    if (v === null) {
      // Primeira vez que essa coleção é acessada: migra os roteiros que
      // antes eram fixos no código. Usa salvarItem (set por id) com IDs
      // fixos, então mesmo que dois monitores abram ao mesmo tempo, a
      // migração nunca duplica os registros.
      Object.entries(ROTEIROS_SEED).forEach(([id, r], i) => {
        window.salvarItem("roteiros_rapidos", { id, titulo: r.t, texto: r.d, timestamp: i, criadoPor: "Migração automática" });
      });
    } else {
      localDB.roteiros_rapidos = Object.entries(v).map(([key, val]) => ({ ...val, id: val.id || key }));
      localDB.roteiros_rapidos.sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0));
    }
    agendarRender();
  });

  window.fbOnValue(window.fbRef(window.fbDB, "teleflow_sandbox/avisos_rh"), (snap) => {
    const v = snap.val();
    localDB.avisos_rh = v ? Object.values(v) : [];
    localDB.avisos_rh.sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
    agendarRender();
    // A checagem de "preciso abrir o modal automaticamente?" roda sempre
    // que essa coleção muda, independente do debounce do render geral.
    window.verificarAvisosRHPendentes();
  });

  window.fbOnValue(window.fbRef(window.fbDB, "teleflow_sandbox/avisos_monitor"), (snap) => {
    const v = snap.val();
    localDB.avisos_monitor = v ? Object.values(v) : [];
    localDB.avisos_monitor.sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
    agendarRender();
    if (document.getElementById("modal-enviar-aviso-monitor")?.classList.contains("open")) {
      window.renderizarHistoricoAvisosMonitor();
    }
    window.verificarAvisosMonitorPendentes();
  });

  window.fbOnValue(window.fbRef(window.fbDB, "teleflow_sandbox/notificacoes"), (snap) => {
    const v = snap.val();
    localDB.notificacoes = v ? Object.values(v) : [];
    if (operadorSessao && localDB.notificacoes.length > controleTamanhoAntigo.notif && controleTamanhoAntigo.notif > 0) {
      const ultima = [...localDB.notificacoes].sort((a,b) => b.timestamp - a.timestamp)[0];
      if (ultima) window.lancarToast(`📢 Novo comunicado: ${ultima.titulo || ultima.mensagem}`, ultima.tipo || "info");
    }
    controleTamanhoAntigo.notif = localDB.notificacoes.length;

    if (!firebaseCarregado) {
      firebaseCarregado = true;
      while (filaPosCarga.length) {
        try { filaPosCarga.shift()(); } catch (e) { console.error(e); }
      }
    }
    agendarRender();
  });
  window.fbOnValue(window.fbRef(window.fbDB, "teleflow_sandbox/mural_colunas"), (snap) => {
    const v = snap.val();
    localDB.mural_colunas = v ? Object.entries(v).map(([key, val]) => ({ ...val, id: val.id || key })) : [];
    localDB.mural_colunas.sort((a, b) => (a.ordem ?? 0) - (b.ordem ?? 0));
    muralColunasCarregado = true;
    agendarRender();
  });

  // Marca carregado em até 4s mesmo se 'notificacoes' estiver vazio
  setTimeout(() => {
    if (!firebaseCarregado) {
      firebaseCarregado = true;
      while (filaPosCarga.length) {
        try { filaPosCarga.shift()(); } catch (e) { console.error(e); }
      }
      agendarRender();
    }
  }, 4_000);

  // Timeout duro de 10s para feedback visual
  setTimeout(() => {
    if (!firebaseCarregado) {
      console.error("[Sincronismo] Firebase não respondeu em 10s.");
      window.lancarToast("Sem conexão com o servidor. Verifique sua internet e recarregue a página (F5).", "danger");
    }
  }, 10_000);
};

// --------------------------------------------------------------------------
// ESCRITAS GRANULARES
// --------------------------------------------------------------------------
function _podeEscrever() {
  if (!window.fbDB) return false;
  if (!firebaseCarregado) {
    console.warn("[Sincronismo] Escrita ignorada: Firebase ainda não carregou.");
    return false;
  }
  return true;
}

window.salvarItem = function (secao, item) {
  if (!_podeEscrever() || !item || !item.id) return;
  try {
    window.fbSet(window.fbRef(window.fbDB, `teleflow_sandbox/${secao}/${item.id}`), item);
  } catch (e) { console.error("[salvarItem]", secao, e); }
};

window.removerItem = function (secao, id) {
  if (!_podeEscrever() || !id) return;
  try {
    window.fbRemove(window.fbRef(window.fbDB, `teleflow_sandbox/${secao}/${id}`));
  } catch (e) { console.error("[removerItem]", secao, id, e); }
};

window.removerVarios = function (secao, ids) {
  if (!_podeEscrever() || !ids || !ids.length) return;
  try {
    const updates = {};
    ids.forEach(id => { updates[`teleflow_sandbox/${secao}/${id}`] = null; });
    window.fbUpdate(window.fbRef(window.fbDB, "/"), updates);
  } catch (e) { console.error("[removerVarios]", secao, e); }
};

window.atualizarCampos = function (secao, id, campos) {
  if (!_podeEscrever() || !id || !campos) return;
  try {
    const updates = {};
    Object.keys(campos).forEach(k => {
      updates[`teleflow_sandbox/${secao}/${id}/${k}`] = campos[k];
    });
    window.fbUpdate(window.fbRef(window.fbDB, "/"), updates);
  } catch (e) { console.error("[atualizarCampos]", secao, id, e); }
};

function aposFirebaseCarregar(fn) {
  if (firebaseCarregado) fn();
  else filaPosCarga.push(fn);
}

// --------------------------------------------------------------------------
// HELPER: lista ordenada de casos a partir do dicionário interno
// --------------------------------------------------------------------------
function listaCasos() {
  return Object.values(localDB.casos)
    .sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
}
function buscarCaso(id) { return localDB.casos[id] || null; }

// --------------------------------------------------------------------------
// NAVEGAÇÃO / HELPERS
// --------------------------------------------------------------------------
window.irPara = function (telaId) {
  document.querySelectorAll(".screen").forEach((s) => s.classList.remove("active"));
  document.getElementById(telaId)?.classList.add("active");
};

window.toggleTheme = function () {
  const body = document.body;
  const novo = body.getAttribute("data-theme") === "dark" ? "light" : "dark";
  body.setAttribute("data-theme", novo);
  localStorage.setItem("teleflow_tema", novo);
  const icon = document.getElementById("theme-icon");
  const text = document.getElementById("theme-text");
  if (icon) icon.className = novo === "dark" ? "fa-solid fa-sun" : "fa-solid fa-moon";
  if (text) text.innerText = novo === "dark" ? "Modo Claro" : "Modo Escuro";
};

window.lancarToast = function (mensagem, tipo = "info") {
  const container = document.getElementById("toast-container");
  if (!container) return;
  const icones = {
    info:    '<i class="fa-solid fa-circle-info"></i>',
    success: '<i class="fa-solid fa-circle-check"></i>',
    danger:  '<i class="fa-solid fa-triangle-exclamation"></i>',
    warning: '<i class="fa-solid fa-triangle-exclamation"></i>',
  };
  const toast = document.createElement("div");
  toast.className = `toast ${tipo}`;
  toast.innerHTML = `${icones[tipo] || icones.info} <span>${escapeHtml(mensagem)}</span>`;
  container.appendChild(toast);
  requestAnimationFrame(() => toast.classList.add("show"));
  setTimeout(() => { toast.classList.remove("show"); setTimeout(() => toast.remove(), 300); }, 4500);
};

function atualizarBadgeChat() {
  ["chat-badge-operador", "chat-badge-monitor"].forEach(id => {
    const el = document.getElementById(id);
    if (!el) return;
    el.textContent = chatNaoLidas;
    el.hidden = chatNaoLidas === 0;
  });
}

// IDs lógicos independem do nome de exibição e da sessão/aba conectada.
function obterIdentidadeChat(sessao, papel) {
  if (!sessao) return "";
  if (papel === "operador") return `operador:pa:${Number(sessao.pa)}`;
  const nome = String(sessao.nome || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase("pt-BR").trim();
  return `monitor:${nome}`;
}

function obterContatosChat() {
  return operadorSessao
    ? getMonitoresAtivosUnicos().map(m => ({ id: m.chatId, nome: m.nome, detalhe: m.status || "Disponível" }))
    : getOperadoresAtivosUnicos().map(o => ({ id: obterIdentidadeChat(o, "operador"), nome: o.nome, detalhe: `PA ${o.pa}` }));
}

function normalizarBuscaChat(valor) {
  return String(valor || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase("pt-BR").trim();
}

function solicitarPermissaoNotificacoes() {
  if (!("Notification" in window) || Notification.permission !== "default") return;
  try {
    const pedido = Notification.requestPermission();
    pedido?.catch(() => {});
  } catch (e) { /* notificações indisponíveis ou bloqueadas pelo navegador */ }
}

function prepararAudioChat() {
  try {
    const AudioContextDisponivel = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextDisponivel) return;
    if (!chatAudioContext || chatAudioContext.state === "closed") chatAudioContext = new AudioContextDisponivel();
    if (chatAudioContext.state === "suspended") chatAudioContext.resume().catch(() => {});
  } catch (e) { /* áudio indisponível neste dispositivo/navegador */ }
}

function tocarSomChat() {
  try {
    const AudioContextDisponivel = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextDisponivel) return;
    if (!chatAudioContext || chatAudioContext.state === "closed") chatAudioContext = new AudioContextDisponivel();
    const emitir = () => {
      if (!chatAudioContext || chatAudioContext.state !== "running") return;
      const agora = chatAudioContext.currentTime;
      const oscilador = chatAudioContext.createOscillator();
      const volume = chatAudioContext.createGain();
      oscilador.type = "sine";
      oscilador.frequency.setValueAtTime(880, agora);
      oscilador.frequency.setValueAtTime(1175, agora + 0.11);
      volume.gain.setValueAtTime(0.0001, agora);
      volume.gain.exponentialRampToValueAtTime(0.16, agora + 0.025);
      volume.gain.exponentialRampToValueAtTime(0.0001, agora + 0.28);
      oscilador.connect(volume).connect(chatAudioContext.destination);
      oscilador.start(agora);
      oscilador.stop(agora + 0.29);
    };
    if (chatAudioContext.state === "suspended") chatAudioContext.resume().then(emitir).catch(() => {});
    else emitir();
  } catch (e) { /* áudio indisponível neste dispositivo/navegador */ }
}

function notificarNovaMensagemChat(msg) {
  tocarSomChat();
  if (!("Notification" in window) || Notification.permission !== "granted") return;
  try {
    const notificacao = new Notification(`Nova mensagem de ${msg.autor || "contato"}`, {
      body: String(msg.texto || "Você recebeu uma nova mensagem.").slice(0, 180),
      tag: `chat-${msg.id}`,
      renotify: false,
    });
    notificacao.onclick = () => {
      window.focus();
      window.alternarChat(true);
      if (msg.autorId) window.selecionarContatoChat(msg.autorId, msg.autor || "Contato");
      notificacao.close();
    };
  } catch (e) { /* alguns navegadores bloqueiam notificações fora de contexto seguro */ }
}


function renderizarStatusDigitandoChat() {
  const status = document.getElementById("chat-contact-status");
  if (!status) return;
  const sessao = operadorSessao || monitorSessao;
  const identidadeAtual = obterIdentidadeChat(sessao, operadorSessao ? "operador" : "monitor");
  const agora = Date.now();
  const digitando = chatContatoSelecionado && chatDigitandoRemoto
    .filter(item => item.autorId === chatContatoSelecionado && item.destinatarioId === identidadeAtual && agora - item.timestamp < 4500)
    .sort((a, b) => b.timestamp - a.timestamp)[0];
  status.textContent = digitando ? `${digitando.autorNome || chatContatoNomeSelecionado} está digitando...` : (chatContatoSelecionado ? "disponível agora" : "Equipe online");
  status.classList.toggle("chat-typing", Boolean(digitando));
  if (chatDigitandoExpiracaoTimer) clearTimeout(chatDigitandoExpiracaoTimer);
  if (digitando) {
    chatDigitandoExpiracaoTimer = setTimeout(renderizarStatusDigitandoChat, Math.max(100, 4600 - (agora - digitando.timestamp)));
  }
}

function publicarDigitandoChat() {
  const sessao = operadorSessao || monitorSessao;
  if (!sessao || !chatContatoSelecionado || !_podeEscrever() || !window.fbRef || !window.fbSet) return;
  const caminho = window.fbRef(window.fbDB, `teleflow_sandbox/chat_digitando/${sessao.id}`);
  chatDigitandoRef = caminho;
  if (chatDigitandoSessaoDisconnectId !== sessao.id && window.fbOnDisconnect) {
    try {
      const limpezaDesconexao = window.fbOnDisconnect(caminho).remove();
      limpezaDesconexao?.catch(() => {});
      chatDigitandoSessaoDisconnectId = sessao.id;
    } catch (e) { /* o timeout local ainda limpa o indicador */ }
  }
  const gravacao = window.fbSet(caminho, {
    autorId: obterIdentidadeChat(sessao, operadorSessao ? "operador" : "monitor"),
    autorNome: sessao.nome,
    destinatarioId: chatContatoSelecionado,
    timestamp: Date.now(),
  });
  gravacao?.catch(() => {});
}

function pararDigitandoChat() {
  if (chatDigitandoTimeout) clearTimeout(chatDigitandoTimeout);
  if (chatDigitandoPublicacaoTimer) clearTimeout(chatDigitandoPublicacaoTimer);
  chatDigitandoTimeout = null;
  chatDigitandoPublicacaoTimer = null;
  const ref = chatDigitandoRef;
  chatDigitandoRef = null;
  if (ref && window.fbRemove) {
    try {
      const remocao = window.fbRemove(ref);
      remocao?.catch(() => {});
    } catch (e) { /* a expiração por timestamp cobre falhas de remoção */ }
  }
}

function atualizarDigitandoChat() {
  const texto = document.getElementById("chat-input")?.value || "";
  const sessao = operadorSessao || monitorSessao;
  if (!sessao || !chatContatoSelecionado || !texto.trim()) {
    pararDigitandoChat();
    return;
  }
  if (chatDigitandoTimeout) clearTimeout(chatDigitandoTimeout);
  chatDigitandoTimeout = setTimeout(pararDigitandoChat, 1700);
  if (!chatDigitandoPublicacaoTimer) {
    publicarDigitandoChat();
    chatDigitandoPublicacaoTimer = setTimeout(() => {
      chatDigitandoPublicacaoTimer = null;
      if (document.getElementById("chat-input")?.value.trim()) publicarDigitandoChat();
    }, 700);
  }
}

function renderizarChat() {
  const box = document.getElementById("chat-messages");
  if (!box) return;
  const mensagensDaConversa = chatMensagens.filter(m =>
    !chatContatoSelecionado || m.autorId === chatContatoSelecionado || m.destinatarioId === chatContatoSelecionado ||
    ((!m.autorId || !m.destinatarioId) && (m.autor === chatContatoNomeSelecionado || m.destinatarioNome === chatContatoNomeSelecionado))
  );
  if (!chatContatoSelecionado) {
    box.innerHTML = `<div class="chat-empty"><i class="fa-regular fa-comments"></i><span>Selecione um contato para iniciar.</span></div>`;
    return;
  }
  if (!mensagensDaConversa.length) {
    box.innerHTML = `<div class="chat-empty"><i class="fa-regular fa-comment-dots"></i><span>Nenhuma mensagem nesta conversa.</span></div>`;
    return;
  }
  const sessao = operadorSessao || monitorSessao;
  const identidadeAtual = obterIdentidadeChat(sessao, operadorSessao ? "operador" : "monitor");
  box.innerHTML = mensagensDaConversa.map(m => {
    const minha = m.autorId === identidadeAtual || (!m.destinatarioId && m.autorId === sessao?.id);
    return `<article class="chat-message ${minha ? "mine" : ""}">
      <div class="chat-message-meta"><strong>${escapeHtml(m.autor)}</strong><span>${new Date(m.timestamp).toLocaleTimeString("pt-BR", {hour:"2-digit", minute:"2-digit"})}</span></div>
      <div class="chat-message-text">${escapeHtml(m.texto)}</div>
    </article>`;
  }).join("");
  box.scrollTop = box.scrollHeight;
}

function renderizarContatosChat() {
  const box = document.getElementById("chat-contact-list");
  if (!box) return;
  const contatos = obterContatosChat();
  if (chatContatoSelecionado && !contatos.some(c => c.id === chatContatoSelecionado)) {
    chatContatoSelecionado = "";
    chatContatoNomeSelecionado = "";
    voltarContatosChat();
    return;
  }
  if (!contatos.length) {
    box.innerHTML = `<div class="chat-contacts-empty"><i class="fa-solid fa-user-slash"></i><span>Nenhum contato online.</span></div>`;
    return;
  }
  const termo = normalizarBuscaChat(document.getElementById("chat-contact-search")?.value);
  const filtrados = contatos.filter(c => !termo || normalizarBuscaChat(`${c.nome} ${c.detalhe}`).includes(termo));
  if (!filtrados.length) {
    box.innerHTML = `<div class="chat-contacts-empty"><i class="fa-solid fa-magnifying-glass"></i><span>Nenhum contato corresponde à pesquisa.</span></div>`;
    return;
  }
  filtrados.sort((a, b) => (chatUltimaAtividadePorContato[b.id] || 0) - (chatUltimaAtividadePorContato[a.id] || 0));
  box.innerHTML = `<div class="chat-contacts-title">${operadorSessao ? "Monitores disponíveis" : "Operadores online"}</div>` + filtrados.map(c => `
    <button type="button" class="chat-contact ${c.id === chatContatoSelecionado ? "active" : ""}" data-chat-id="${escapeHtml(c.id)}" data-chat-nome="${escapeHtml(c.nome)}">
      <span class="chat-avatar">${escapeHtml(c.nome.charAt(0).toUpperCase())}</span>
      <span class="chat-contact-copy"><strong>${escapeHtml(c.nome)}</strong><small><i class="fa-solid fa-circle"></i> ${escapeHtml(c.detalhe)}</small></span>
      ${chatNaoLidasPorContato[c.id] ? `<span class="chat-contact-unread" aria-label="${chatNaoLidasPorContato[c.id]} mensagem(ns) não lida(s)">${chatNaoLidasPorContato[c.id] > 99 ? "99+" : chatNaoLidasPorContato[c.id]}</span>` : ""}
    </button>`).join("");
  box.querySelectorAll("[data-chat-id]").forEach(el => {
    el.addEventListener("click", () => window.selecionarContatoChat(el.dataset.chatId, el.dataset.chatNome));
  });
}

window.selecionarContatoChat = function (id, nome) {
  pararDigitandoChat();
  chatContatoSelecionado = id || "";
  chatContatoNomeSelecionado = nome || "";
  if (chatContatoSelecionado && chatNaoLidasPorContato[chatContatoSelecionado]) {
    chatNaoLidas = Math.max(0, chatNaoLidas - chatNaoLidasPorContato[chatContatoSelecionado]);
    delete chatNaoLidasPorContato[chatContatoSelecionado];
    atualizarBadgeChat();
  }
  const input = document.getElementById("chat-input");
  const submit = document.querySelector(".chat-compose button[type='submit']");
  const titulo = document.getElementById("chat-contact-title");
  const status = document.getElementById("chat-contact-status");
  if (input) { input.disabled = !chatContatoSelecionado; input.placeholder = chatContatoSelecionado ? `Mensagem para ${chatContatoNomeSelecionado}...` : "Digite uma mensagem..."; }
  if (submit) submit.disabled = !chatContatoSelecionado;
  if (titulo) titulo.textContent = chatContatoNomeSelecionado || "Selecione um contato";
  if (status) renderizarStatusDigitandoChat();
  document.getElementById("chat-widget")?.classList.toggle("conversa-aberta", Boolean(chatContatoSelecionado));
  renderizarContatosChat();
  renderizarChat();
  if (chatContatoSelecionado) input?.focus();
};

window.voltarContatosChat = function () {
  pararDigitandoChat();
  chatContatoSelecionado = "";
  chatContatoNomeSelecionado = "";
  document.getElementById("chat-widget")?.classList.remove("conversa-aberta");
  const input = document.getElementById("chat-input");
  const submit = document.querySelector(".chat-compose button[type='submit']");
  if (input) input.disabled = true;
  if (submit) submit.disabled = true;
  const titulo = document.getElementById("chat-contact-title");
  const status = document.getElementById("chat-contact-status");
  if (titulo) titulo.textContent = "Selecione um contato";
  if (status) status.textContent = "Equipe online";
  status?.classList.remove("chat-typing");
  renderizarContatosChat();
  renderizarChat();
}

window.alternarChat = function (forcar) {
  const widget = document.getElementById("chat-widget");
  if (!widget) return;
  chatAberto = typeof forcar === "boolean" ? forcar : !chatAberto;
  if (!chatAberto) pararDigitandoChat();
  widget.hidden = !chatAberto;
  const status = document.getElementById("chat-status");
  if (status) status.textContent = chatContatoSelecionado ? `Conversa com ${chatContatoNomeSelecionado}` : "Escolha um contato para conversar";
  renderizarContatosChat();
  if (chatAberto) {
    renderizarChat();
    if (chatContatoSelecionado) document.getElementById("chat-input")?.focus();
  }
};

window.enviarMensagemChat = function (event) {
  event?.preventDefault();
  const sessao = operadorSessao || monitorSessao;
  const input = document.getElementById("chat-input");
  const texto = input?.value.trim();
  if (!sessao || !texto || !window.fbPush || !_podeEscrever()) return;
  pararDigitandoChat();
  const contato = obterContatosChat().find(c => c.id === chatContatoSelecionado);
  if (!contato) {
    window.lancarToast("Selecione um contato para enviar a mensagem.", "warning");
    return;
  }
  const msg = {
    id: "chat_" + Date.now() + "_" + Math.random().toString(36).slice(2, 8),
    autorId: obterIdentidadeChat(sessao, operadorSessao ? "operador" : "monitor"),
    autorSessaoId: sessao.id, autor: sessao.nome, papel: operadorSessao ? "operador" : "monitor",
    destino: operadorSessao ? "monitores" : "operadores", destinatarioId: contato.id,
    destinatarioNome: contato.nome, texto, timestamp: Date.now(),
  };
  const destino = window.fbPush(window.fbRef(window.fbDB, "teleflow_sandbox/chat_temporario"));
  window.fbSet(destino, msg);
  chatMensagens.push(msg);
  chatMensagens = chatMensagens.slice(-80);
  chatUltimaAtividadePorContato[contato.id] = msg.timestamp;
  input.value = "";
  renderizarContatosChat();
  renderizarChat();
  renderizarStatusDigitandoChat();
  setTimeout(() => window.fbRemove(destino), CHAT_RETENCAO_MS);
};

window.lancarNotificacaoVisualRH = function (texto) {
  window.lancarToast(texto, "warning");
  if ("Notification" in window && Notification.permission === "granted") {
    new Notification("📋 Chamado do RH • Teleflow", { body: texto });
  }
  try {
    // Bipe curto (dois tons) via WebAudio, sem depender de arquivo externo.
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    [880, 660].forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.001, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.25, ctx.currentTime + i * 0.22 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + i * 0.22 + 0.2);
      osc.connect(gain).connect(ctx.destination);
      osc.start(ctx.currentTime + i * 0.22);
      osc.stop(ctx.currentTime + i * 0.22 + 0.22);
    });
  } catch (e) { /* ambiente sem suporte a áudio — ignora silenciosamente */ }
};

// --------------------------------------------------------------------------
// AVISOS DO RH (chamado presencial do operador até a sala do RH)
// --------------------------------------------------------------------------
// Verifica se existe algum aviso "Pendente" endereçado à PA do operador
// logado nesta aba e, se houver, força a abertura do modal obrigatório —
// mesmo que o operador não tenha clicado em nada. Persiste entre F5 porque
// a condição é sempre "existe algo Pendente pra minha PA no banco?".
window.verificarAvisosRHPendentes = function () {
  if (!operadorSessao) return;
  const modal = document.getElementById("modal-aviso-rh");
  if (!modal) return;

  const pendentes = localDB.avisos_rh
    .filter(a => a.status === "Pendente" && Number(a.pa) === Number(operadorSessao.pa))
    .sort((a, b) => a.timestamp - b.timestamp); // mais antigo primeiro

  if (pendentes.length === 0) {
    if (modal.classList.contains("open")) modal.classList.remove("open");
    avisoRHModalAtualId = null;
    return;
  }

  const proximo = pendentes[0];

  // Toca alerta sonoro/visual só na primeira vez que este aviso aparece nesta aba.
  if (!avisosRHJaNotificados.has(proximo.id)) {
    avisosRHJaNotificados.add(proximo.id);
    window.lancarNotificacaoVisualRH(`RH está chamando você (PA ${proximo.pa}) até ${proximo.local || "a sala do RH"}.`);
  }

  // Já está exibindo esse mesmo aviso? Não precisa reabrir.
  if (avisoRHModalAtualId === proximo.id && modal.classList.contains("open")) return;

  avisoRHModalAtualId = proximo.id;
  document.getElementById("aviso-rh-hora").innerHTML =
    `<i class="fa-regular fa-clock"></i> ${new Date(proximo.timestamp).toLocaleString("pt-BR")}`;
  document.getElementById("aviso-rh-local").innerText = proximo.local || "Sala do RH";
  document.getElementById("aviso-rh-mensagem").innerText = proximo.mensagem || "";

  const btnConfirmar = document.getElementById("modal-btn-confirmar-aviso-rh");
  btnConfirmar.onclick = function () { window.confirmarAvisoRH(proximo.id); };

  modal.classList.add("open");
};

window.confirmarAvisoRH = function (id) {
  if (!_podeEscrever()) return;
  window.fbUpdate(window.fbRef(window.fbDB, `teleflow_sandbox/avisos_rh/${id}`), {
    status: "Confirmado",
    confirmadoEm: Date.now(),
  });
  document.getElementById("modal-aviso-rh")?.classList.remove("open");
  avisoRHModalAtualId = null;
  window.lancarToast("Confirmado. Dirija-se ao RH.", "success");
};

window.criarAvisoRHMock = function () {
  if (!rhSessao) return;
  const pa = document.getElementById("rh-aviso-pa")?.value.trim();
  const operadorNome = document.getElementById("rh-aviso-operador")?.value.trim();
  const local = document.getElementById("rh-aviso-local")?.value.trim() || "Sala do RH";
  const mensagem = document.getElementById("rh-aviso-mensagem")?.value.trim() || "";

  if (!pa || isNaN(Number(pa))) { window.lancarToast("Informe o número da PA do operador.", "danger"); return; }

  const aviso = {
    id: "rh_" + Date.now() + "_" + Math.random().toString(36).slice(2, 7),
    pa: Number(pa),
    operador: operadorNome || "",
    local, mensagem,
    criadoPor: rhSessao.nome,
    timestamp: Date.now(),
    status: "Pendente",
    confirmadoEm: null,
  };
  window.salvarItem("avisos_rh", aviso);

  window.limparSelecaoOperadorRH();
  document.getElementById("rh-aviso-mensagem").value = "";
  window.lancarToast(`Chamado enviado para a PA ${pa}.`, "success");
};

window.cancelarAvisoRHMock = function (id) {
  window.removerItem("avisos_rh", id);
  window.lancarToast("Chamado removido.", "info");
};

window.abrirModalEnviarAvisoMonitor = function () {
  window.atualizarSelectsCategoriaMural();
  window.irPara("tela-mural-monitor");
  window.renderizarQuadroMonitor();
};

window.fecharModalEnviarAvisoMonitor = function () {
  window.fecharFormularioAvisoMonitor();
  window.irPara("tela-monitor");
};

window.fecharFormularioAvisoMonitor = function () {
  document.getElementById("modal-enviar-aviso-monitor")?.classList.remove("open");
  window.cancelarEdicaoAvisoMonitor();
};

window.abrirFormularioAvisoMonitor = function (categoriaId) {
  window.cancelarEdicaoAvisoMonitor();
  window.atualizarSelectsCategoriaMural();
  const categoria = document.getElementById("monitor-aviso-categoria");
  if (categoriaId && categoria) categoria.value = categoriaId;
  document.getElementById("modal-enviar-aviso-monitor")?.classList.add("open");
};

window.renderizarHistoricoAvisosMonitor = function () {
  const cont = document.getElementById("lista-avisos-monitor-historico");
  const contador = document.getElementById("count-avisos-monitor");
  if (!cont) return;
  if (contador) contador.innerText = localDB.avisos_monitor.length;
  if (localDB.avisos_monitor.length === 0) {
    cont.innerHTML = `<div style="color:var(--text-muted); padding:10px; text-align:center; font-style:italic;">Nenhum comunicado enviado ainda.</div>`;
    return;
  }
  cont.innerHTML = localDB.avisos_monitor.map(a => `
    <div class="notif-history-item">
      <div>
        <strong>${escapeHtml(a.titulo || "Comunicado")}</strong>
        <span class="mural-history-category">${escapeHtml(obterCategoriasMural().find(c => c.id === categoriaMural(a))?.nome || "Informativos internos")}</span>
        <div class="aviso-rich-preview" style="color:var(--text-muted); font-size:0.82rem; margin-top:4px;">${htmlMensagemAviso(a.mensagem || "")}</div>
        <div class="nh-time">
          Enviado por ${escapeHtml(a.criadoPor || "Monitoria")} · ${new Date(a.timestamp).toLocaleString("pt-BR")}
        </div>
      </div>
      <div style="display:flex; gap:8px; flex-shrink:0;">
        <button class="btn-secondary" onclick="editarAvisoMonitorMock('${escapeHtml(a.id)}')">
          <i class="fa-solid fa-pen"></i> Editar
        </button>
        <button class="btn-danger" onclick="excluirAvisoMonitorMock('${escapeHtml(a.id)}')">
          <i class="fa-solid fa-trash"></i> Excluir
        </button>
      </div>
    </div>`).join("");
};

window.cancelarEdicaoAvisoMonitor = function () {
  const titulo = document.getElementById("monitor-aviso-titulo");
  const mensagem = document.getElementById("monitor-aviso-mensagem");
  const idEdicao = document.getElementById("monitor-aviso-id-edicao");
  const botaoEnviar = document.getElementById("btn-enviar-aviso-monitor");
  const botaoCancelar = document.getElementById("btn-cancelar-edicao-aviso-mon");
  if (titulo) titulo.value = "";
  if (mensagem) mensagem.innerHTML = "";
  const categoria = document.getElementById("monitor-aviso-categoria");
  if (categoria) categoria.value = obterCategoriasMural()[0]?.id || "";
  if (idEdicao) idEdicao.value = "";
  if (botaoEnviar) botaoEnviar.innerHTML = '<i class="fa-solid fa-paper-plane"></i> Transmitir para todos';
  if (botaoCancelar) botaoCancelar.style.display = "none";
  avisoMonitorEditandoId = null;
};

window.editarAvisoMonitorMock = function (id) {
  const aviso = localDB.avisos_monitor.find(a => a.id === id);
  if (!aviso) return;
  avisoMonitorEditandoId = id;
  document.getElementById("monitor-aviso-titulo").value = aviso.titulo || "";
  document.getElementById("monitor-aviso-mensagem").innerHTML = htmlMensagemAviso(aviso.mensagem || "");
  window.atualizarSelectsCategoriaMural();
  document.getElementById("monitor-aviso-categoria").value = categoriaMural(aviso);
  document.getElementById("monitor-aviso-id-edicao").value = id;
  document.getElementById("btn-enviar-aviso-monitor").innerHTML = '<i class="fa-solid fa-floppy-disk"></i> Salvar alterações';
  document.getElementById("btn-cancelar-edicao-aviso-mon").style.display = "inline-flex";
  document.getElementById("modal-enviar-aviso-monitor")?.classList.add("open");
};

window.excluirAvisoMonitorMock = function (id) {
  if (!confirm("Deseja realmente remover este comunicado?")) return;
  localDB.avisos_monitor = localDB.avisos_monitor.filter(a => a.id !== id);
  window.removerItem("avisos_monitor", id);
  if (avisoMonitorEditandoId === id || document.getElementById("monitor-aviso-id-edicao")?.value === id) {
    window.cancelarEdicaoAvisoMonitor();
  }
  window.lancarToast("Comunicado removido.", "info");
  window.renderizarHistoricoAvisosMonitor();
  window.renderizarQuadroMonitor();
};

window.enviarAvisoMonitorMock = function () {
  if (!monitorSessao) return;
  const titulo = document.getElementById("monitor-aviso-titulo")?.value.trim();
  const editorMensagem = document.getElementById("monitor-aviso-mensagem");
  const mensagem = sanitizarHtmlAviso(editorMensagem?.innerHTML || "");
  const textoMensagem = editorMensagem?.innerText?.trim() || "";
  const categoria = document.getElementById("monitor-aviso-categoria")?.value || obterCategoriasMural()[0]?.id;
  const idEdicao = document.getElementById("monitor-aviso-id-edicao")?.value || avisoMonitorEditandoId;
  if (!titulo || !textoMensagem) {
    window.lancarToast("Preencha o título e a mensagem do comunicado.", "danger");
    return;
  }

  if (idEdicao) {
    const aviso = localDB.avisos_monitor.find(a => a.id === idEdicao);
    if (!aviso) {
      window.lancarToast("Comunicado não encontrado.", "warning");
      window.cancelarEdicaoAvisoMonitor();
      return;
    }
    const avisoAtualizado = { ...aviso, titulo, mensagem, categoria };
    Object.assign(aviso, avisoAtualizado);
    window.salvarItem("avisos_monitor", avisoAtualizado);
    window.lancarToast("Comunicado atualizado com sucesso.", "success");
  } else {
    const aviso = {
      id: "aviso_mon_" + Date.now() + "_" + Math.random().toString(36).slice(2, 7),
      titulo,
      mensagem,
      categoria,
      criadoPor: monitorSessao.nome,
      timestamp: Date.now(),
    };
    localDB.avisos_monitor.push(aviso);
    window.salvarItem("avisos_monitor", aviso);
    window.lancarToast("Aviso transmitido aos operadores.", "success");
  }
  window.cancelarEdicaoAvisoMonitor();
  window.fecharFormularioAvisoMonitor();
  window.renderizarQuadroMonitor();
};

window.verificarAvisosMonitorPendentes = function () {
  if (!operadorSessao) return;
  const modal = document.getElementById("modal-aviso-monitor");
  if (!modal) return;
  const lidos = JSON.parse(localStorage.getItem(CHAVE_AVISOS_MONITOR_LIDOS) || "[]");
  const pendentes = localDB.avisos_monitor
    .filter(a => !lidos.includes(a.id))
    .sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0));

  if (pendentes.length === 0) {
    modal.classList.remove("open");
    avisoMonitorModalAtualId = null;
    return;
  }

  const proximo = pendentes[0];
  if (avisoMonitorModalAtualId === proximo.id && modal.classList.contains("open")) return;
  avisoMonitorModalAtualId = proximo.id;
  document.getElementById("aviso-monitor-autor").innerHTML =
    `<i class="fa-solid fa-user-shield"></i> Monitor: <strong>${escapeHtml(proximo.criadoPor || "Monitoria")}</strong>`;
  document.getElementById("aviso-monitor-hora").innerHTML =
    `<i class="fa-regular fa-clock"></i> ${new Date(proximo.timestamp).toLocaleString("pt-BR")}`;
  document.getElementById("aviso-monitor-titulo").innerText = proximo.titulo || "Comunicado";
  document.getElementById("aviso-monitor-mensagem").innerHTML = htmlMensagemAviso(proximo.mensagem || "");
  document.getElementById("modal-btn-confirmar-aviso-monitor").onclick = function () {
    window.confirmarAvisoMonitor(proximo.id);
  };
  modal.classList.add("open");
};

window.confirmarAvisoMonitor = function (id) {
  const lidos = JSON.parse(localStorage.getItem(CHAVE_AVISOS_MONITOR_LIDOS) || "[]");
  if (!lidos.includes(id)) lidos.push(id);
  localStorage.setItem(CHAVE_AVISOS_MONITOR_LIDOS, JSON.stringify(lidos));
  document.getElementById("modal-aviso-monitor")?.classList.remove("open");
  avisoMonitorModalAtualId = null;
  window.lancarToast("Comunicado marcado como lido.", "success");
  window.verificarAvisosMonitorPendentes();
  window.renderizarSino();
};

window.lancarNotificacaoVisualMonitor = function (texto) {
  window.lancarToast(texto, "danger");
  if ("Notification" in window && Notification.permission === "granted") {
    new Notification("🚨 Suporte presencial • Teleflow", { body: texto });
  }
  tocarBipeAlerta([784, 784]);
};

// --------------------------------------------------------------------------
// TÍTULO DA ABA PISCANDO — alerta que o monitor percebe mesmo trocado de aba
// ou minimizado, sem depender de som. Usado só pro chamado presencial.
// --------------------------------------------------------------------------
const tituloOriginalDocumento = document.title;
let intervalPiscaTitulo = null;

window.iniciarPiscaTitulo = function (mensagem) {
  if (intervalPiscaTitulo) return; // já piscando — não duplica o interval
  let mostrandoAlerta = false;
  intervalPiscaTitulo = setInterval(() => {
    document.title = mostrandoAlerta ? tituloOriginalDocumento : mensagem;
    mostrandoAlerta = !mostrandoAlerta;
  }, 1000);
};

window.pararPiscaTitulo = function () {
  if (intervalPiscaTitulo) { clearInterval(intervalPiscaTitulo); intervalPiscaTitulo = null; }
  document.title = tituloOriginalDocumento;
};

// Assim que o monitor volta o foco pra aba, para de piscar (ele já percebeu).
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) window.pararPiscaTitulo();
});

// Bipe curto reutilizável (mesma técnica do aviso do RH, isolado numa função
// própria pra não mexer em nada que já funcionava).
function tocarBipeAlerta(frequencias) {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    frequencias.forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.001, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.25, ctx.currentTime + i * 0.22 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + i * 0.22 + 0.2);
      osc.connect(gain).connect(ctx.destination);
      osc.start(ctx.currentTime + i * 0.22);
      osc.stop(ctx.currentTime + i * 0.22 + 0.22);
    });
  } catch (e) { /* ambiente sem suporte a áudio — ignora silenciosamente */ }
}

// --------------------------------------------------------------------------
// NOTIFICAÇÃO PRO OPERADOR: monitor a caminho da PA dele
// --------------------------------------------------------------------------
const alertasPaCaminhoNotificados = new Set();

window.lancarNotificacaoVisualOperadorCaminho = function (texto) {
  window.lancarToast(texto, "success");
  if ("Notification" in window && Notification.permission === "granted") {
    new Notification("🚗 Monitor a caminho • Teleflow", { body: texto });
  }
  tocarBipeAlerta([660, 880]);
};

window.toggleArquivoRetratil = function () {
  const container = document.getElementById("container-arquivo-retratil");
  const seta = document.getElementById("archive-arrow");
  if (!container || !seta) return;
  arquivoAberto = !arquivoAberto;
  container.classList.toggle("open", arquivoAberto);
  seta.className = arquivoAberto ? "fa-solid fa-chevron-up" : "fa-solid fa-chevron-down";
};

// --------------------------------------------------------------------------
// ROTEIROS RÁPIDOS
// --------------------------------------------------------------------------
// Conteúdo original, hoje usado só como semente (seed) pra popular o
// Firebase na primeira vez que o app rodar com essa coleção vazia. Depois
// da migração, quem manda são os registros em localDB.roteiros_rapidos —
// gerenciáveis pelo monitor, sem precisar mexer em código.
const ROTEIROS_SEED = {
  erroAgendamento: { t: "Erro de Agendamento", d: `ADM: \nCaso: \nOS: \nSA-\nCidade: \nTerritório: \nMotivo: \nErro: Não foi possível realizar o agendamento nesse momento. Mas não se preocupe, estamos buscando o melhor horário para encaixe e o cliente será informado.\nDisponibilidade: o dia todo` },
  desbloqueio:     { t: "Desbloqueio", d: `Caso:\nCPF:` },
  telefonia:       { t: "Problema com Telefonia", d: `Caso:\nTelefonia Móvel ou Fixa: \nCPF do cliente:\nNome do Completo do Cliente:\nADM do cliente:\nNúmero da linha:\nProblema relatado:\nProcedimentos realizados:` },
  cancelamento:    { t: "Cancelamento não efetuado", d: `Caso atual da NCC: (seu caso)\nCPF: \nADM: \n\nCaso retenção: (caso gerado pela retenção)\n\nCliente em contato com a Retenção foi informado sobre o cancelamento, mas o plano continuou ativo.\n\n(Data do atendimento com a retenção)\nProtocolo Chat: (protocolo do chat do atendimento com a retenção)\n(colocar o nome do operador da retenção que atendeu)` },
  transferencia:   { t: "Autorização de Transferência", d: `Monitor que autorizou:\nCaso:\nSetor a ser transferido: \nMotivo do cancelamento ou da transferência para outro setor:\nOfertado:` },
  fatura:          { t: "Correção de Fatura", d: `Descrição\nCaso:\nCPF:\nContrato ADM:\nMotivo:` },
  desconto:        { t: "Desconto autorizado", d: `Descrição\nMonitor que autorizou:\n\nADM: \nValor do desconto: \nTempo do desconto: \nTotal do desconto: \nMotivo:\n\nCaso:\nCPF:` },
};

window.aplicarRoteiroDinamico = function (id) {
  const titulo = document.getElementById("caso-titulo");
  const desc = document.getElementById("caso-descricao");
  const r = localDB.roteiros_rapidos.find(x => x.id === id);
  if (!titulo || !desc || !r) return;
  titulo.value = r.titulo;
  desc.value = r.texto;
  autoResizeTextarea(desc);
  window.lancarToast("Roteiro rápido inserido no formulário.", "info");
};

let setorAtivoPainel = null;

window.togglePainelSetor = function (setor) {
  const painel = document.getElementById("painel-atalhos-expansivel");
  const btnRet = document.getElementById("btn-sec-retencao");
  const btnSac = document.getElementById("btn-sec-sac");
  const titulo = document.getElementById("titulo-setor-painel");

  if (setorAtivoPainel === setor && painel.style.display === "block") {
    fecharPainelAtalhos();
    return;
  }

  setorAtivoPainel = setor;
  painel.style.display = "block";

  btnRet?.classList.toggle("active", setor === "retencao");
  btnSac?.classList.toggle("active", setor === "sac");

  if (titulo) {
    titulo.innerHTML = setor === "retencao"
      ? '<i class="fa-solid fa-handshake"></i> Atalhos do Setor de Retenção'
      : '<i class="fa-solid fa-headset"></i> Atalhos do Setor de SAC / Suporte';
  }

  renderizarRoteirosOperador();
};

window.fecharPainelAtalhos = function () {
  const painel = document.getElementById("painel-atalhos-expansivel");
  if (painel) painel.style.display = "none";
  setorAtivoPainel = null;

  document.getElementById("btn-sec-retencao")?.classList.remove("active");
  document.getElementById("btn-sec-sac")?.classList.remove("active");
};

function renderizarRoteirosOperador() {
  const cont = document.getElementById("grid-roteiros-operador");
  if (!cont || !setorAtivoPainel) return;
  if (localDB.roteiros_rapidos.length === 0) {
    cont.innerHTML = `<div style="color:var(--text-muted); font-size:0.85rem; font-style:italic; padding:10px;">Nenhum roteiro cadastrado no sistema.</div>`;
    return;
  }

  const filtrados = localDB.roteiros_rapidos.filter(r => {
    const categorias = r.categorias || [];
    if (categorias.length === 0) return true;
    return categorias.includes(setorAtivoPainel);
  });

  if (filtrados.length === 0) {
    cont.innerHTML = `<div style="color:var(--text-muted); font-size:0.85rem; font-style:italic; padding:10px;">Nenhum atalho cadastrado para este setor.</div>`;
    return;
  }

  cont.innerHTML = filtrados.map(r =>
    `<button class="btn-shortcut" onclick="aplicarRoteiroEErro('${escapeHtml(r.id)}')">${escapeHtml(r.titulo)}</button>`
  ).join("");
}

window.aplicarRoteiroEErro = function (id) {
  aplicarRoteiroDinamico(id);
  fecharPainelAtalhos();
};

// --------------------------------------------------------------------------
// GERENCIAMENTO DOS ROTEIROS (MONITOR)
// --------------------------------------------------------------------------
let roteiroEditandoId = null;

window.abrirModalRoteiros = function () {
  if (!monitorSessao) return;
  renderizarRoteirosMonitor();
  document.getElementById("modal-roteiros")?.classList.add("open");
};

window.fecharModalRoteiros = function () {
  document.getElementById("modal-roteiros")?.classList.remove("open");
  window.cancelarEdicaoRoteiroMock();
};

window.salvarRoteiroMonitorMock = function () {
  if (!monitorSessao) return;
  const tituloEl = document.getElementById("roteiro-titulo-input");
  const textoEl = document.getElementById("roteiro-texto-input");
  const catRet = document.getElementById("roteiro-cat-retencao")?.checked;
  const catSac = document.getElementById("roteiro-cat-sac")?.checked;
  const titulo = tituloEl?.value.trim();
  const texto = textoEl?.value.trim();
  if (!titulo || !texto) { window.lancarToast("Preencha o título e o texto do roteiro.", "danger"); return; }

  const categorias = [];
  if (catRet) categorias.push('retencao');
  if (catSac) categorias.push('sac');

  if (roteiroEditandoId) {
    const existente = localDB.roteiros_rapidos.find(r => r.id === roteiroEditandoId);
    window.salvarItem("roteiros_rapidos", { ...existente, titulo, texto, categorias });
    window.lancarToast("Roteiro atualizado.", "success");
  } else {
    const novo = {
      id: "rt_" + Date.now() + "_" + Math.random().toString(36).slice(2, 7),
      titulo, texto, categorias,
      timestamp: Date.now(),
      criadoPor: monitorSessao.nome,
    };
    window.salvarItem("roteiros_rapidos", novo);
    window.lancarToast("Roteiro adicionado.", "success");
  }
  window.cancelarEdicaoRoteiroMock();
};

window.editarRoteiroMonitorMock = function (id) {
  const r = localDB.roteiros_rapidos.find(x => x.id === id);
  if (!r) return;
  roteiroEditandoId = id;
  document.getElementById("roteiro-titulo-input").value = r.titulo || "";
  document.getElementById("roteiro-texto-input").value = r.texto || "";
  const categorias = r.categorias || [];
  document.getElementById("roteiro-cat-retencao").checked = categorias.includes('retencao');
  document.getElementById("roteiro-cat-sac").checked = categorias.includes('sac');
  document.getElementById("btn-salvar-roteiro").innerHTML = '<i class="fa-solid fa-check"></i> Salvar alterações';
  document.getElementById("btn-cancelar-edicao-roteiro").style.display = "inline-flex";
  document.getElementById("roteiro-titulo-input").scrollIntoView({ behavior: "smooth", block: "center" });
};

window.cancelarEdicaoRoteiroMock = function () {
  roteiroEditandoId = null;
  document.getElementById("roteiro-titulo-input").value = "";
  document.getElementById("roteiro-texto-input").value = "";
  if (document.getElementById("roteiro-cat-retencao")) document.getElementById("roteiro-cat-retencao").checked = false;
  if (document.getElementById("roteiro-cat-sac")) document.getElementById("roteiro-cat-sac").checked = false;
  document.getElementById("btn-salvar-roteiro").innerHTML = '<i class="fa-solid fa-plus"></i> Adicionar roteiro';
  document.getElementById("btn-cancelar-edicao-roteiro").style.display = "none";
};

window.excluirRoteiroMonitorMock = function (id) {
  if (!confirm("Excluir este roteiro? Ele deixa de aparecer para os operadores imediatamente.")) return;
  window.removerItem("roteiros_rapidos", id);
  if (roteiroEditandoId === id) window.cancelarEdicaoRoteiroMock();
  window.lancarToast("Roteiro removido.", "info");
};

function renderizarRoteirosMonitor() {
  const cont = document.getElementById("lista-roteiros-monitor");
  const contador = document.getElementById("count-roteiros");
  if (!cont) return;
  if (contador) contador.innerText = localDB.roteiros_rapidos.length;
  if (localDB.roteiros_rapidos.length === 0) {
    cont.innerHTML = `<div style="color:var(--text-muted); padding:10px; text-align:center; font-style:italic;">Nenhum roteiro cadastrado ainda.</div>`;
    return;
  }
  cont.innerHTML = localDB.roteiros_rapidos.map(r => `
    <div class="notif-history-item">
      <div>
        <strong>${escapeHtml(r.titulo)}</strong>
        <div style="white-space:pre-wrap; color:var(--text-muted); font-size:0.82rem; margin-top:4px;">${escapeHtml(r.texto)}</div>
      </div>
      <div style="display:flex; gap:8px; flex-shrink:0;">
        <button onclick="editarRoteiroMonitorMock('${escapeHtml(r.id)}')"><i class="fa-solid fa-pen"></i> Editar</button>
        <button onclick="excluirRoteiroMonitorMock('${escapeHtml(r.id)}')"><i class="fa-solid fa-trash"></i> Excluir</button>
      </div>
    </div>`).join("");
}

// --------------------------------------------------------------------------
// MULTI-SESSÃO DO MONITOR + HEARTBEAT
// --------------------------------------------------------------------------
function getMonitoresAtivosUnicos() {
  const agora = Date.now();
  const ativos = localDB.monitores_online.filter(m =>
    !m.lastSeen || (agora - m.lastSeen) < HEARTBEAT_EXPIRACAO
  );
  const porNome = new Map();
  ativos.forEach(m => {
    const atual = porNome.get(m.nome);
    if (!atual) porNome.set(m.nome, { nome: m.nome, chatId: obterIdentidadeChat(m, "monitor"), status: m.status || "Disponível", sessoes: 1 });
    else {
      atual.sessoes++;
      if (m.status === "Disponível") atual.status = "Disponível";
    }
  });
  return Array.from(porNome.values());
}

// Operadores conectados agora, deduplicados por PA (a última sessão a bater
// heartbeat naquela PA "vence" — reflete quem está fisicamente lá).
function getOperadoresAtivosUnicos() {
  const agora = Date.now();
  const ativos = localDB.operadores_online.filter(o =>
    !o.lastSeen || (agora - o.lastSeen) < HEARTBEAT_EXPIRACAO
  );
  const porPA = new Map();
  ativos.forEach(o => {
    const atual = porPA.get(o.pa);
    if (!atual || (o.lastSeen || 0) > (atual.lastSeen || 0)) porPA.set(o.pa, o);
  });
  return Array.from(porPA.values()).sort((a, b) => a.pa - b.pa);
}

function dispararHeartbeat() {
  aposFirebaseCarregar(() => {
    if (monitorSessao) {
      window.salvarItem("monitores_online", {
        id: monitorSessao.id,
        sessionId: monitorSessao.sessionId,
        nome: monitorSessao.nome,
        status: monitorSessao.status,
        lastSeen: Date.now(),
      });
    }
    if (operadorSessao) {
      window.salvarItem("operadores_online", {
        id: operadorSessao.id,
        nome: operadorSessao.nome,
        pa: operadorSessao.pa,
        lastSeen: Date.now(),
      });
    }
  });
}

function iniciarHeartbeat() {
  pararHeartbeat();
  dispararHeartbeat();
  heartbeatTimer = setInterval(dispararHeartbeat, HEARTBEAT_INTERVALO);
}

function pararHeartbeat() {
  if (heartbeatTimer) { clearInterval(heartbeatTimer); heartbeatTimer = null; }
}

// Limpa sessões fantasmas (apenas elas — nunca casos)
setInterval(() => {
  if (!firebaseCarregado) return;
  const agora = Date.now();
  const fantasmasMonitor = localDB.monitores_online.filter(m =>
    m.lastSeen && (agora - m.lastSeen) >= HEARTBEAT_EXPIRACAO
  );
  if (fantasmasMonitor.length) {
    window.removerVarios("monitores_online", fantasmasMonitor.map(m => m.id));
  }
  const fantasmasOperador = localDB.operadores_online.filter(o =>
    o.lastSeen && (agora - o.lastSeen) >= HEARTBEAT_EXPIRACAO
  );
  if (fantasmasOperador.length) {
    window.removerVarios("operadores_online", fantasmasOperador.map(o => o.id));
  }
}, 30_000);

window.addEventListener("beforeunload", () => {
  if (!window.fbDB) return;
  try {
    if (chatDigitandoRef) window.fbRemove(chatDigitandoRef);
    if (monitorSessao) window.fbRemove(window.fbRef(window.fbDB, `teleflow_sandbox/monitores_online/${monitorSessao.id}`));
    if (operadorSessao) window.fbRemove(window.fbRef(window.fbDB, `teleflow_sandbox/operadores_online/${operadorSessao.id}`));
  } catch (e) {}
});

// --------------------------------------------------------------------------
// FLUXOS DO OPERADOR
// --------------------------------------------------------------------------
window.iniciarSessaoOperadorMock = function () {
  const nome = document.getElementById("op-nome")?.value.trim().replace(/\s+/g, " ");
  const pa   = document.getElementById("op-pa")?.value.trim();
  if (!nome || !pa) { window.lancarToast("Preencha seu nome e o número da PA.", "danger"); return; }

  // Exige nome + sobrenome (nome composto) para reduzir ambiguidade de
  // operadores com o mesmo primeiro nome — enquanto não há cadastro fixo
  // de usuários, esta é a validação possível.
  const partesNome = nome.split(" ").filter(Boolean);
  if (partesNome.length < 2 || partesNome.some(p => p.length < 2)) {
    window.lancarToast("Informe seu nome completo (ex: Maria Souza).", "danger");
    return;
  }

  operadorSessao = {
    id: "op_" + Date.now() + "_" + Math.random().toString(36).slice(2, 7),
    nome, pa: parseInt(pa, 10),
  };
  chatInicioSessao = Date.now(); chatMensagens = []; chatNaoLidas = 0; chatMonitorSelecionado = ""; chatContatoSelecionado = ""; chatContatoNomeSelecionado = ""; chatNaoLidasPorContato = {}; chatUltimaAtividadePorContato = {}; atualizarBadgeChat();
  sessionStorage.setItem("teleflow_op_session", JSON.stringify(operadorSessao));

  solicitarPermissaoNotificacoes();

  document.getElementById("txt-op-nome").innerText = nome;
  document.getElementById("txt-op-pa").innerText   = `PA ${pa}`;
  document.getElementById("form-identificacao").style.display = "none";
  document.getElementById("area-operador").style.display      = "block";

  iniciarHeartbeat();
  window.lancarToast(`Bem-vindo, ${nome}! Conectado à fila.`, "success");
  window.renderizarTudo();
  window.alternarChat(true);
};

window.limparSessaoESairMock = function () {
  pararDigitandoChat();
  pararHeartbeat();
  if (operadorSessao) window.removerItem("operadores_online", operadorSessao.id);
  sessionStorage.removeItem("teleflow_op_session");
  operadorSessao = null;
  chatMensagens = []; chatNaoLidas = 0; chatContatoSelecionado = ""; chatContatoNomeSelecionado = ""; chatNaoLidasPorContato = {}; chatUltimaAtividadePorContato = {}; window.alternarChat(false); atualizarBadgeChat();
  document.getElementById("form-identificacao").style.display = "block";
  document.getElementById("area-operador").style.display      = "none";
  const nome = document.getElementById("op-nome"); if (nome) nome.value = "";
  const pa = document.getElementById("op-pa"); if (pa) pa.value = "";
  window.irPara("tela-login");
};

// SEMPRE cria caso novo. Edição agora é via modal-editar-caso.
window.enviarCasoMock = function () {
  if (!operadorSessao) return;
  const inputTitulo = document.getElementById("caso-titulo");
  const inputDesc = document.getElementById("caso-descricao");
  const selectMonitor = document.getElementById("caso-monitor-direcionado");

  const titulo = inputTitulo?.value.trim();
  const descricao = inputDesc?.value.trim();
  const monitorDirecionado = selectMonitor?.value || "";

  if (!titulo || !descricao) { window.lancarToast("Preencha o título e a descrição do caso.", "danger"); return; }

  const caso = {
    id: "C-" + Date.now() + "-" + Math.floor(1000 + Math.random() * 9000),
    operador: operadorSessao.nome,
    pa: operadorSessao.pa,
    titulo, descricao,
    monitorDirecionado,
    direcionadoEm: monitorDirecionado ? Date.now() : null,
    status: "Pendente",
    timestamp: Date.now(),
    monitorAtendente: "",
    respostaFeedback: "",
  };
  localDB.casos[caso.id] = caso;
  window.salvarItem("casos", caso);
  window.lancarToast("Caso enviado para triagem.", "success");

  if (inputTitulo) inputTitulo.value = "";
  if (inputDesc) inputDesc.value = "";
  if (selectMonitor) selectMonitor.value = "";
};

/* --------------------------------------------------------------------------
   EDIÇÃO DO CASO (operador) — agora em modal próprio.
   Permitida em Pendente E em "Em Verificação" (atualiza só título/desc/
   direcionamento; nunca toca status nem monitorAtendente). Apenas
   "Concluído" não pode ser editado.
   -------------------------------------------------------------------------- */
window.editarCasoOperadorMock = function (id) {
  const caso = buscarCaso(id);
  if (!caso) { window.lancarToast("Caso não encontrado.", "danger"); return; }
  if (caso.status === "Concluído") {
    window.lancarToast("Este chamado já foi concluído e não pode ser editado.", "warning");
    return;
  }

  document.getElementById("editar-caso-id").value = caso.id;
  document.getElementById("editar-caso-titulo").value = caso.titulo || "";
  document.getElementById("editar-caso-descricao").value = caso.descricao || "";
  document.getElementById("editar-caso-monitor").value = caso.monitorDirecionado || "";

  const aviso = document.getElementById("editar-caso-aviso");
  if (caso.status === "Em Verificação") {
    aviso.style.display = "block";
    aviso.innerHTML = `<i class="fa-solid fa-circle-info"></i> Este caso já foi assumido por <strong>${escapeHtml(caso.monitorAtendente || "um monitor")}</strong>. Suas alterações serão atualizadas para o monitor sem retirar o caso da tratativa.`;
  } else {
    aviso.style.display = "none";
    aviso.innerHTML = "";
  }

  document.getElementById("modal-editar-caso").classList.add("open");
};

window.fecharModalEdicaoCaso = function () {
  document.getElementById("modal-editar-caso")?.classList.remove("open");
};

window.salvarEdicaoCaso = function () {
  const id = document.getElementById("editar-caso-id").value;
  if (!id) return;
  const caso = buscarCaso(id);
  if (!caso) { window.lancarToast("Caso não está mais disponível.", "warning"); window.fecharModalEdicaoCaso(); return; }
  if (caso.status === "Concluído") {
    window.lancarToast("Este chamado já foi concluído.", "warning");
    window.fecharModalEdicaoCaso();
    return;
  }

  const titulo = document.getElementById("editar-caso-titulo").value.trim();
  const descricao = document.getElementById("editar-caso-descricao").value.trim();
  const monitorDirecionado = document.getElementById("editar-caso-monitor").value || "";

  if (!titulo || !descricao) { window.lancarToast("Preencha o título e a descrição.", "danger"); return; }

  // Escrita por campo: status e monitorAtendente NUNCA são tocados,
  // por isso o caso continua na fila do monitor que assumiu.
  const updates = { titulo, descricao, monitorDirecionado };
  if (monitorDirecionado && monitorDirecionado !== caso.monitorDirecionado) {
    updates.direcionadoEm = Date.now();
  } else if (!monitorDirecionado) {
    updates.direcionadoEm = null;
  }
  Object.assign(caso, updates);
  window.atualizarCampos("casos", id, updates);
  window.lancarToast("Chamado atualizado com sucesso.", "success");
  window.fecharModalEdicaoCaso();
};

window.cancelarCasoOperadorMock = function (id) {
  const caso = buscarCaso(id);
  if (!caso) return;
  if (caso.status !== "Pendente") { window.lancarToast("Não é possível cancelar um chamado em andamento.", "danger"); return; }
  if (!confirm("Deseja realmente cancelar e excluir este chamado?")) return;
  const atual = buscarCaso(id);
  if (!atual) { window.lancarToast("Chamado não está mais disponível.", "warning"); return; }
  if (atual.status !== "Pendente") {
    window.lancarToast(`Não foi possível cancelar: o chamado agora está "${atual.status}".`, "warning");
    return;
  }
  delete localDB.casos[id];
  window.removerItem("casos", id);
  window.lancarToast("Chamado removido da fila.", "info");
};

window.chamarMonitorMock = function () {
  if (!operadorSessao) return;
  if (localDB.alertas_pa.some((a) => a.pa === operadorSessao.pa && a.status === "Aguardando")) {
    window.lancarToast("Você já possui uma solicitação ativa.", "danger"); return;
  }
  const alerta = {
    id: "A-" + Date.now() + "-" + Math.floor(1000 + Math.random() * 9000),
    pa: operadorSessao.pa, operador: operadorSessao.nome,
    status: "Aguardando", timestamp: Date.now(),
  };
  localDB.alertas_pa.push(alerta);
  window.salvarItem("alertas_pa", alerta);
  window.lancarToast("Alerta emitido. Aguarde o monitor na sua PA.", "success");
};

window.cancelarAlertaPresencialOperadorMock = function (id) {
  localDB.alertas_pa = localDB.alertas_pa.filter((a) => a.id !== id);
  window.removerItem("alertas_pa", id);
  window.lancarToast("Solicitação cancelada.", "info");
};

window.dispensarComunicado = function (id) {
  const lidas = JSON.parse(localStorage.getItem(CHAVE_NOTIF_LIDAS) || "[]");
  if (!lidas.includes(id)) lidas.push(id);
  localStorage.setItem(CHAVE_NOTIF_LIDAS, JSON.stringify(lidas));
  window.renderizarSino();
  window.renderizarMural();
};

window.dispensarAvisoMonitor = function (id) {
  const lidos = JSON.parse(localStorage.getItem(CHAVE_AVISOS_MONITOR_LIDOS) || "[]");
  if (!lidos.includes(id)) lidos.push(id);
  localStorage.setItem(CHAVE_AVISOS_MONITOR_LIDOS, JSON.stringify(lidos));
  window.renderizarSino();
  window.renderizarMural();
};

// --------------------------------------------------------------------------
// SINO DE NOTIFICAÇÕES (OPERADOR)
// --------------------------------------------------------------------------
let notifExpandidaId = null;

function notificacoesAtivasParaOperador() {
  const lidas = JSON.parse(localStorage.getItem(CHAVE_NOTIF_LIDAS) || "[]");
  const lidasMonitor = JSON.parse(localStorage.getItem(CHAVE_AVISOS_MONITOR_LIDOS) || "[]");
  const notificacoes = [...localDB.notificacoes]
    .map(n => ({ ...n, lido: lidas.includes(n.id) }));
  const avisosMonitor = localDB.avisos_monitor.map(a => ({
    ...a,
    id: "monitor_" + a.id,
    origemId: a.id,
    titulo: `Monitoria: ${a.titulo || "Comunicado"}`,
    tipo: "info",
    categoria: a.categoria || "informativos_internos",
    lido: lidasMonitor.includes(a.id),
    monitoria: true,
  }));
  return [...notificacoes, ...avisosMonitor].sort((a, b) => b.timestamp - a.timestamp);
}

window.renderizarSino = function () {
  if (!operadorSessao) return;
  const ativas = notificacoesAtivasParaOperador();
  const badge = document.getElementById("bell-badge");
  if (!badge) return;
  const naoLidas = ativas.filter(n => !n.lido);
  if (naoLidas.length > 0) {
    badge.style.display = "flex";
    badge.innerText = naoLidas.length > 99 ? "99+" : String(naoLidas.length);
  } else {
    badge.style.display = "none";
  }
};

window.abrirModalNotificacoes = function () {
  notifExpandidaId = null;
  window.irPara("tela-mural");
  window.renderizarMural();
};

window.fecharModalNotificacoes = function () {
  notifExpandidaId = null;
  window.irPara("tela-operador");
};

window.expandirNotificacao = function (id) {
  notifExpandidaId = notifExpandidaId === id ? null : id;
  window.renderizarMural();
};

window.definirVisualizacaoMural = function (visualizacao) {
  if (visualizacao !== "lista" && visualizacao !== "quadro") return;
  localStorage.setItem(CHAVE_MURAL_VISUALIZACAO, visualizacao);
  window.renderizarMural();
};

function categoriaMural(n) {
  const categorias = obterCategoriasMural();
  if (categorias.some(c => c.id === n.categoria)) return n.categoria;
  return categorias.find(c => c.id === "informativos_internos")?.id || categorias[0]?.id || "";
}

function obterCategoriasMural() {
  const colunas = localDB.mural_colunas.length ? [...localDB.mural_colunas] : [...COLUNAS_MURAL_PADRAO];
  return colunas.sort((a, b) => (a.ordem ?? 0) - (b.ordem ?? 0));
}

function persistirColunasMural(colunas) {
  if (!_podeEscrever()) {
    window.lancarToast("Aguarde a conexão com o mural antes de alterar as colunas.", "warning");
    return false;
  }
  const idsAntigos = localDB.mural_colunas.map(c => c.id);
  colunas.forEach((coluna, ordem) => window.salvarItem("mural_colunas", { ...coluna, ordem }));
  idsAntigos.filter(id => !colunas.some(c => c.id === id)).forEach(id => window.removerItem("mural_colunas", id));
  localDB.mural_colunas = colunas.map((coluna, ordem) => ({ ...coluna, ordem }));
  window.renderizarMural();
  window.renderizarGestaoColunasMural();
  window.atualizarSelectsCategoriaMural();
  return true;
}

let colunaMuralEditandoId = null;
let colunaMenuAbertoId = null;
window.salvarColunaMural = function () {
  if (!monitorSessao) return;
  if (!muralColunasCarregado) { window.lancarToast("Aguarde o carregamento das colunas do mural.", "warning"); return; }
  const input = document.getElementById("mural-coluna-nome");
  const nome = input?.value.trim();
  if (!nome) { window.lancarToast("Informe o nome da coluna.", "warning"); return; }
  const atuais = obterCategoriasMural();
  if (atuais.some(c => c.nome.toLocaleLowerCase("pt-BR") === nome.toLocaleLowerCase("pt-BR") && c.id !== colunaMuralEditandoId)) {
    window.lancarToast("Já existe uma coluna com esse nome.", "warning"); return;
  }
  const estavaEditando = Boolean(colunaMuralEditandoId);
  let atualizadas;
  if (colunaMuralEditandoId) {
    atualizadas = atuais.map(c => c.id === colunaMuralEditandoId ? { ...c, nome } : c);
  } else {
    const id = `coluna_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    atualizadas = [...atuais, { id, nome, ordem: atuais.length }];
  }
  if (!persistirColunasMural(atualizadas)) return;
  window.cancelarEdicaoColunaMural();
  window.lancarToast(estavaEditando ? "Coluna atualizada." : "Coluna criada.", "success");
};

window.editarColunaMural = function (id) {
  if (!monitorSessao || !muralColunasCarregado) return;
  const coluna = obterCategoriasMural().find(c => c.id === id);
  if (!coluna) return;
  window.abrirFormularioNovaColunaMural();
  colunaMuralEditandoId = id;
  document.getElementById("mural-coluna-nome").value = coluna.nome;
  document.getElementById("mural-coluna-salvar").innerHTML = '<i class="fa-solid fa-floppy-disk"></i> Salvar lista';
  document.getElementById("mural-coluna-cancelar").hidden = false;
  document.getElementById("mural-coluna-nome").focus();
  colunaMenuAbertoId = null;
  window.renderizarQuadroMonitor();
};

window.abrirFormularioNovaColunaMural = function () {
  const form = document.getElementById("mural-nova-coluna-form");
  if (!form) return;
  if (form.hidden) {
    window.cancelarEdicaoColunaMural();
    form.hidden = false;
  }
  document.getElementById("mural-coluna-nome")?.focus();
};

window.cancelarEdicaoColunaMural = function () {
  colunaMuralEditandoId = null;
  const input = document.getElementById("mural-coluna-nome");
  if (input) input.value = "";
  const botao = document.getElementById("mural-coluna-salvar");
  if (botao) botao.innerHTML = '<i class="fa-solid fa-plus"></i> Criar lista';
  const cancelar = document.getElementById("mural-coluna-cancelar");
  if (cancelar) cancelar.hidden = true;
  const form = document.getElementById("mural-nova-coluna-form");
  if (form) form.hidden = true;
};

window.excluirColunaMural = function (id) {
  if (!monitorSessao || !muralColunasCarregado) return;
  if (!_podeEscrever()) { window.lancarToast("Aguarde a conexão com o mural antes de excluir colunas.", "warning"); return; }
  const atuais = obterCategoriasMural();
  if (atuais.length <= 1) { window.lancarToast("O mural precisa manter ao menos uma coluna.", "warning"); return; }
  const coluna = atuais.find(c => c.id === id);
  if (!coluna || !confirm(`Excluir a coluna “${coluna.nome}”? Os avisos nela serão movidos para outra coluna.`)) return;
  const restantes = atuais.filter(c => c.id !== id);
  const destino = restantes.find(c => c.id === "informativos_internos") || restantes[0];
  localDB.notificacoes.filter(n => n.categoria === id).forEach(n => {
    n.categoria = destino.id;
    window.salvarItem("notificacoes", n);
  });
  localDB.avisos_monitor.filter(n => n.categoria === id).forEach(n => {
    n.categoria = destino.id;
    window.salvarItem("avisos_monitor", n);
  });
  if (!persistirColunasMural(restantes)) return;
  if (colunaMuralEditandoId === id) window.cancelarEdicaoColunaMural();
  colunaMenuAbertoId = null;
  window.lancarToast(`Coluna excluída. Os avisos foram movidos para “${destino.nome}”.`, "success");
};

window.moverColunaMural = function (id, direcao) {
  if (!monitorSessao || !muralColunasCarregado) return;
  const atuais = obterCategoriasMural();
  const indice = atuais.findIndex(c => c.id === id);
  const destino = indice + direcao;
  if (indice < 0 || destino < 0 || destino >= atuais.length) return;
  [atuais[indice], atuais[destino]] = [atuais[destino], atuais[indice]];
  persistirColunasMural(atuais);
};

window.reordenarColunaMural = function (idOrigem, idDestino) {
  if (!monitorSessao || !muralColunasCarregado || idOrigem === idDestino) return;
  const atuais = obterCategoriasMural();
  const origem = atuais.findIndex(c => c.id === idOrigem);
  const destino = atuais.findIndex(c => c.id === idDestino);
  if (origem < 0 || destino < 0) return;
  const [coluna] = atuais.splice(origem, 1);
  atuais.splice(destino, 0, coluna);
  persistirColunasMural(atuais);
};

window.renderizarGestaoColunasMural = function () { window.renderizarQuadroMonitor(); };

window.alternarMenuColunaMural = function (id) {
  colunaMenuAbertoId = colunaMenuAbertoId === id ? null : id;
  window.renderizarQuadroMonitor();
};

window.moverCartaoMural = function (tipo, id, categoriaId) {
  if (!monitorSessao || !obterCategoriasMural().some(c => c.id === categoriaId)) return;
  const lista = tipo === "monitor" ? localDB.avisos_monitor : localDB.notificacoes;
  const aviso = lista.find(item => item.id === id);
  if (!aviso || aviso.categoria === categoriaId) return;
  aviso.categoria = categoriaId;
  window.salvarItem(tipo === "monitor" ? "avisos_monitor" : "notificacoes", aviso);
  window.renderizarQuadroMonitor();
  window.lancarToast("Comunicado movido para outra lista.", "success");
};

window.renderizarQuadroMonitor = function () {
  const board = document.getElementById("mural-monitor-board");
  if (!board) return;
  window.atualizarSelectsCategoriaMural();
  if (!muralColunasCarregado) {
    board.innerHTML = '<p class="mural-board-loading">Carregando listas do quadro…</p>';
    return;
  }
  const colunas = obterCategoriasMural();
  const cartoes = [
    ...localDB.notificacoes.map(a => ({ ...a, _tipoMural: "admin" })),
    ...localDB.avisos_monitor.map(a => ({ ...a, _tipoMural: "monitor" })),
  ];
  const naoLidos = cartoes.length;
  const subtitulo = document.getElementById("mural-monitor-subtitle");
  if (subtitulo) subtitulo.textContent = `${colunas.length} listas · ${naoLidos} comunicado(s)`;
  board.innerHTML = colunas.map(coluna => {
    const itens = cartoes.filter(a => categoriaMural(a) === coluna.id)
      .sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
    const menuAberto = colunaMenuAbertoId === coluna.id;
    return `<section class="mural-column mural-monitor-column" data-coluna-id="${escapeHtml(coluna.id)}">
      <header class="mural-column-header mural-monitor-column-header" draggable="true" data-drag-list="${escapeHtml(coluna.id)}" title="Arraste para reorganizar esta lista">
        <h3>${escapeHtml(coluna.nome)}</h3>
        <div class="mural-list-menu-wrap">
          <span class="mural-list-count">${itens.length}</span>
          <button type="button" class="mural-list-menu-button" onclick="alternarMenuColunaMural('${escapeHtml(coluna.id)}')" aria-label="Opções da lista ${escapeHtml(coluna.nome)}"><i class="fa-solid fa-ellipsis"></i></button>
          <div class="mural-list-menu ${menuAberto ? "open" : ""}">
            <button type="button" onclick="editarColunaMural('${escapeHtml(coluna.id)}')"><i class="fa-solid fa-pen"></i> Renomear lista</button>
            <button type="button" class="danger-action" onclick="excluirColunaMural('${escapeHtml(coluna.id)}')"><i class="fa-solid fa-trash"></i> Excluir lista</button>
          </div>
        </div>
      </header>
      <div class="mural-column-cards mural-monitor-cards" data-drop-coluna="${escapeHtml(coluna.id)}">
        ${itens.length ? itens.map(a => {
          const monitor = a._tipoMural === "monitor";
          const tipo = (a.tipo || "info").replace(/[^a-z]/gi, "");
          return `<article class="notif-item mural-card ${tipo} mural-monitor-card" draggable="true" data-card-type="${monitor ? "monitor" : "admin"}" data-card-id="${escapeHtml(a.id)}">
            <div class="mural-card-labels"><span class="notif-pill notif-pill-${tipo}">${monitor ? "MONITORIA" : tipo.toUpperCase()}</span></div>
            <div class="mural-card-date">${new Date(a.timestamp || Date.now()).toLocaleString("pt-BR")}${a.criadoPor ? ` · ${escapeHtml(a.criadoPor)}` : a.autor ? ` · ${escapeHtml(a.autor)}` : ""}</div>
            <strong class="mural-card-title">${escapeHtml(a.titulo || "Comunicado")}</strong>
            <div class="notif-item-preview">${monitor ? htmlMensagemAviso(a.mensagem || "") : nl2br(a.mensagem || "")}</div>
            <div class="mural-card-actions">
              <span class="mural-drag-hint"><i class="fa-solid fa-grip-vertical"></i> Arraste para mover</span>
              ${monitor
                ? `<div class="mural-card-buttons"><button type="button" onclick="editarAvisoMonitorMock('${escapeHtml(a.id)}')" aria-label="Editar comunicado"><i class="fa-solid fa-pen"></i></button><button type="button" class="danger-action" onclick="excluirAvisoMonitorMock('${escapeHtml(a.id)}')" aria-label="Excluir comunicado"><i class="fa-solid fa-trash"></i></button></div>`
                : `<select class="mural-card-move-select" aria-label="Mover comunicado para outra lista" onchange="moverCartaoMural('admin', '${escapeHtml(a.id)}', this.value)">${colunas.map(c => `<option value="${escapeHtml(c.id)}" ${c.id === categoriaMural(a) ? "selected" : ""}>Mover para: ${escapeHtml(c.nome)}</option>`).join("")}</select>`}
            </div>
          </article>`;
        }).join("") : '<div class="mural-column-empty">Solte cartões aqui ou adicione um comunicado</div>'}
      </div>
      <button type="button" class="mural-add-card" onclick="abrirFormularioAvisoMonitor('${escapeHtml(coluna.id)}')"><i class="fa-solid fa-plus"></i> Adicionar um cartão</button>
    </section>`;
  }).join("") + `<button type="button" class="mural-add-list-tile" onclick="abrirFormularioNovaColunaMural()"><i class="fa-solid fa-plus"></i> Adicionar outra lista</button>`;

  board.querySelectorAll(".mural-monitor-card[draggable='true']").forEach(card => {
    card.addEventListener("dragstart", event => {
      card.classList.add("dragging");
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData("text/plain", JSON.stringify({ type: card.dataset.cardType, id: card.dataset.cardId }));
    });
    card.addEventListener("dragend", () => card.classList.remove("dragging"));
  });
  board.querySelectorAll("[data-drag-list]").forEach(header => {
    header.addEventListener("dragstart", event => {
      if (event.target.closest("button")) { event.preventDefault(); return; }
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData("text/plain", JSON.stringify({ type: "list", id: header.dataset.dragList }));
    });
  });
  board.querySelectorAll(".mural-monitor-column").forEach(column => {
    column.addEventListener("dragover", event => {
      if (!Array.from(event.dataTransfer.types).includes("text/plain")) return;
      event.preventDefault();
    });
    column.addEventListener("drop", event => {
      let payload;
      try { payload = JSON.parse(event.dataTransfer.getData("text/plain")); } catch { return; }
      if (payload.type !== "list") return;
      event.preventDefault();
      event.stopPropagation();
      window.reordenarColunaMural(payload.id, column.dataset.colunaId);
    });
  });
  board.querySelectorAll("[data-drop-coluna]").forEach(target => {
    target.addEventListener("dragover", event => { event.preventDefault(); target.classList.add("drag-over"); });
    target.addEventListener("dragleave", event => { if (!target.contains(event.relatedTarget)) target.classList.remove("drag-over"); });
    target.addEventListener("drop", event => {
      event.preventDefault();
      target.classList.remove("drag-over");
      try {
        const card = JSON.parse(event.dataTransfer.getData("text/plain"));
        window.moverCartaoMural(card.type, card.id, target.dataset.dropColuna);
      } catch (error) { console.warn("Não foi possível mover o cartão.", error); }
    });
  });
};

window.atualizarSelectsCategoriaMural = function () {
  const colunas = obterCategoriasMural();
  ["admin-notif-categoria", "monitor-aviso-categoria"].forEach(id => {
    const select = document.getElementById(id);
    if (!select) return;
    const selecionada = select.value;
    select.innerHTML = colunas.map(c => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.nome)}</option>`).join("");
    if (colunas.some(c => c.id === selecionada)) select.value = selecionada;
  });
};

function renderizarCardMural(n) {
  const expandida = notifExpandidaId === n.id;
  const tipo = (n.tipo || "info").replace(/[^a-z]/gi, "");
  const titulo = n.titulo || "Comunicado";
  const statusLeitura = n.lido ? "Lido" : "Não lido";
  const idDispensa = n.monitoria
    ? `dispensarAvisoMonitor('${escapeHtml(n.origemId)}')`
    : `dispensarComunicado('${escapeHtml(n.id)}')`;
  return `
    <article class="notif-item mural-card ${tipo} ${expandida ? "expandida" : ""}" onclick="expandirNotificacao('${escapeHtml(n.id)}')">
      <div class="mural-card-labels">
        <span class="notif-pill notif-pill-${tipo}">${tipo.toUpperCase()}</span>
        <span class="mural-read-state ${n.lido ? "is-read" : "is-unread"}">${n.lido ? '<i class="fa-solid fa-check"></i>' : '<i class="fa-regular fa-circle"></i>'} ${statusLeitura}</span>
      </div>
      <div class="mural-card-date">${new Date(n.timestamp || Date.now()).toLocaleString("pt-BR")}</div>
      <strong class="mural-card-title">${escapeHtml(titulo)}</strong>
      <div class="notif-item-body">
        ${expandida
          ? `<div class="notif-item-full">${n.monitoria ? htmlMensagemAviso(n.mensagem || "") : nl2br(n.mensagem || "")}</div>`
          : `<div class="notif-item-preview">${n.monitoria ? htmlMensagemAviso(n.mensagem || "") : nl2br(n.mensagem || "")}</div>`}
      </div>
      <div class="mural-card-actions">
        ${!expandida ? '<span class="notif-item-hint">Toque para expandir</span>' : '<span></span>'}
        ${!n.lido ? `<button class="mural-mark-read" onclick="event.stopPropagation(); ${idDispensa}" title="Marcar como lido"><i class="fa-solid fa-check"></i> Marcar como lido</button>` : ""}
      </div>
    </article>`;
}

window.renderizarMural = function () {
  const lista = document.getElementById("mural-lista");
  const quadro = document.getElementById("mural-quadro");
  if (!lista || !quadro) return;
  const ativas = notificacoesAtivasParaOperador();
  const view = localStorage.getItem(CHAVE_MURAL_VISUALIZACAO) === "quadro" ? "quadro" : "lista";
  const btnLista = document.getElementById("mural-view-lista");
  const btnQuadro = document.getElementById("mural-view-quadro");
  document.getElementById("mural-count").textContent = `${ativas.filter(n => !n.lido).length} não lido(s) · ${ativas.length} aviso(s)`;
  lista.hidden = view !== "lista";
  quadro.hidden = view !== "quadro";
  btnLista?.classList.toggle("active", view === "lista");
  btnQuadro?.classList.toggle("active", view === "quadro");
  btnLista?.setAttribute("aria-pressed", String(view === "lista"));
  btnQuadro?.setAttribute("aria-pressed", String(view === "quadro"));
  if (ativas.length === 0) {
    const vazio = `<div class="notif-modal-empty">
      <i class="fa-solid fa-bell-slash"></i>
      <p>Nenhum comunicado no momento.</p>
    </div>`;
    lista.innerHTML = vazio;
  } else {
    lista.innerHTML = ativas.map(renderizarCardMural).join("");
  }
  quadro.innerHTML = obterCategoriasMural().map(categoria => {
    const cards = ativas.filter(n => categoriaMural(n) === categoria.id);
    return `<section class="mural-column" aria-label="${escapeHtml(categoria.nome)}">
      <header class="mural-column-header"><h3>${escapeHtml(categoria.nome)}</h3><span>${cards.length}</span></header>
      <div class="mural-column-cards">${cards.length ? cards.map(renderizarCardMural).join("") : '<p class="mural-column-empty">Nenhum aviso</p>'}</div>
    </section>`;
  }).join("");
};

// --------------------------------------------------------------------------
// FLUXOS DO MONITOR
// --------------------------------------------------------------------------
function gerarSessionId() {
  return Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 8);
}

window.loginMonitorMock = function () {
  const nome  = document.getElementById("monitor-nome-login")?.value;
  const senha = document.getElementById("monitor-senha-login")?.value;
  if (!nome || !senha) { window.lancarToast("Selecione seu nome e insira a credencial.", "danger"); return; }
  if (MONITOR_PASSWORD && senha !== MONITOR_PASSWORD) { window.lancarToast("Senha incorreta.", "danger"); return; }

  const sessionId = gerarSessionId();
  monitorSessao = {
    id: "M-" + nome.toLowerCase() + "-" + sessionId,
    sessionId, nome, status: "Disponível",
  };
  chatInicioSessao = Date.now(); chatMensagens = []; chatNaoLidas = 0; chatMonitorSelecionado = ""; chatContatoSelecionado = ""; chatContatoNomeSelecionado = ""; chatNaoLidasPorContato = {}; chatUltimaAtividadePorContato = {}; atualizarBadgeChat();
  sessionStorage.setItem("teleflow_mon_session", JSON.stringify(monitorSessao));

  aposFirebaseCarregar(() => {
    window.salvarItem("monitores_online", {
      id: monitorSessao.id, sessionId, nome, status: "Disponível", lastSeen: Date.now(),
    });
  });

  solicitarPermissaoNotificacoes();

  document.getElementById("txt-nome-monitor-logado").innerHTML =
    `<i class="fa-solid fa-user-shield"></i> Monitor conectado: <strong>${escapeHtml(nome)}</strong>`;
  document.getElementById("monitor-senha-login").value = "";
  document.getElementById("monitor-nome-login").value = "";

  window.irPara("tela-monitor");
  window.lancarToast(`Console inicializado para ${nome}.`, "success");
  iniciarHeartbeat();
  window.alternarChat(true);
};

window.deslogarMonitorMock = function () {
  pararDigitandoChat();
  if (monitorSessao) {
    const idSair = monitorSessao.id;
    window.removerItem("monitores_online", idSair);
  }
  pararHeartbeat();
  sessionStorage.removeItem("teleflow_mon_session");
  monitorSessao = null;
  chatMensagens = []; chatNaoLidas = 0; chatContatoSelecionado = ""; chatContatoNomeSelecionado = ""; chatNaoLidasPorContato = {}; chatUltimaAtividadePorContato = {}; window.alternarChat(false); atualizarBadgeChat();
  window.irPara("tela-login");
};

window.alterarStatusMonitorMock = function (novoStatus) {
  if (!monitorSessao) return;
  monitorSessao.status = novoStatus;
  sessionStorage.setItem("teleflow_mon_session", JSON.stringify(monitorSessao));
  const registro = {
    id: monitorSessao.id, sessionId: monitorSessao.sessionId,
    nome: monitorSessao.nome, status: novoStatus, lastSeen: Date.now(),
  };
  const optDisp = document.getElementById("status-opt-disp");
  const optNp = document.getElementById("status-opt-np");
  if (optDisp) optDisp.className = novoStatus === "Disponível" ? "status-opt active-disp" : "status-opt";
  if (optNp)   optNp.className   = novoStatus === "Não Perturbe" ? "status-opt active-np" : "status-opt";
  window.lancarToast(`Status alterado: ${novoStatus === "Disponível" ? "Disponível" : "Indisponível"}`, "info");
  window.salvarItem("monitores_online", registro);
};

window.atenderCasoMonitorMock = function (id) {
  if (!monitorSessao) return;
  const caso = buscarCaso(id);
  if (!caso) return;
  if (caso.status === "Concluído") {
    window.lancarToast("Este chamado já foi concluído.", "warning"); return;
  }
  if (caso.status === "Em Verificação") {
    // Mesmo que outro monitor tenha assumido, abrimos o modal para que
    // qualquer monitor possa visualizar e (se necessário) concluir.
    window.abrirModalCaso(id);
    return;
  }
  caso.status = "Em Verificação";
  caso.monitorAtendente = monitorSessao.nome;
  window.atualizarCampos("casos", id, {
    status: "Em Verificação",
    monitorAtendente: monitorSessao.nome,
  });
  window.lancarToast(`Você assumiu a tratativa do chamado ${id}.`, "success");
  window.abrirModalCaso(id);
};

/*
 * concluirCasoMonitorMock
 * Qualquer monitor logado pode finalizar, mesmo que outro monitor tenha
 * assumido (cenário: Monitor A foi embora deixando aberto, Monitor B fecha).
 * Registramos quem efetivamente concluiu em monitorAtendente para que o
 * relatório/visualização reflita a realidade.
 */
window.concluirCasoMonitorMock = function (id, feedbackTexto) {
  const caso = buscarCaso(id);
  if (!caso) return;
  if (!monitorSessao) { window.lancarToast("Faça login como monitor para concluir.", "danger"); return; }
  if (caso.status === "Concluído") { window.lancarToast("Caso já está concluído.", "warning"); return; }

  const resposta = feedbackTexto || "Atendimento avaliado e concluído pela supervisão.";
  const concluidoEm = Date.now();
  const quemConclui = monitorSessao.nome;

  caso.status = "Concluído";
  caso.respostaFeedback = resposta;
  caso.concluidoEm = concluidoEm;
  caso.monitorAtendente = quemConclui; // quem finalizou de fato

  window.atualizarCampos("casos", id, {
    status: "Concluído",
    respostaFeedback: resposta,
    concluidoEm: concluidoEm,
    monitorAtendente: quemConclui,
  });
  window.lancarToast(`Chamado ${id} solucionado.`, "success");
};

window.atenderAlertaPresencialMock = function (id) {
  if (!monitorSessao) return;
  const alerta = localDB.alertas_pa.find((a) => a.id === id);
  if (!alerta) {
    window.lancarToast("Este chamado não existe mais (o operador pode ter cancelado).", "warning");
    return;
  }
  // Grava o objeto inteiro (não só os campos alterados) — se o operador
  // cancelar bem nesse instante, uma escrita parcial recriaria o nó no
  // Firebase faltando pa/operador/id. Reenviar o objeto completo evita isso.
  const atualizado = { ...alerta, status: "Em Atendimento", monitorAtendente: monitorSessao.nome };
  window.salvarItem("alertas_pa", atualizado);
  window.lancarToast(`Deslocamento registrado para a PA ${alerta.pa}.`, "info");
};

window.concluirAlertaPresencialMock = function (id) {
  localDB.alertas_pa = localDB.alertas_pa.filter((a) => a.id !== id);
  window.removerItem("alertas_pa", id);
  window.lancarToast("Suporte presencial concluído.", "success");
};

// --------------------------------------------------------------------------
// FLUXOS DO ADMIN
// --------------------------------------------------------------------------
window.loginAdminMock = function () {
  const senha = document.getElementById("admin-senha-login")?.value;
  if (!senha) { window.lancarToast("Insira a senha administrativa.", "danger"); return; }
  if (senha !== ADMIN_PASSWORD) { window.lancarToast("Senha incorreta.", "danger"); return; }

  adminSessao = { logadoEm: Date.now() };
  sessionStorage.setItem("teleflow_admin_session", JSON.stringify(adminSessao));
  document.getElementById("admin-senha-login").value = "";
  window.irPara("tela-admin");
  window.lancarToast("Painel administrativo desbloqueado.", "success");
  window.trocarAbaAdmin("relatorios");
};

window.deslogarAdminMock = function () {
  sessionStorage.removeItem("teleflow_admin_session");
  adminSessao = null;
  window.irPara("tela-login");
};

window.loginRHMock = function () {
  const nome = document.getElementById("rh-nome-login")?.value.trim();
  const senha = document.getElementById("rh-senha-login")?.value;
  if (!nome || !senha) { window.lancarToast("Preencha seu nome e a senha do RH.", "danger"); return; }
  if (senha !== RH_PASSWORD) { window.lancarToast("Senha incorreta.", "danger"); return; }

  rhSessao = { nome, logadoEm: Date.now() };
  sessionStorage.setItem("teleflow_rh_session", JSON.stringify(rhSessao));

  solicitarPermissaoNotificacoes();

  document.getElementById("rh-senha-login").value = "";
  document.getElementById("txt-nome-rh-logado").innerHTML =
    `<i class="fa-solid fa-id-badge"></i> RH conectado: <strong>${escapeHtml(rhSessao.nome)}</strong>`;
  window.irPara("tela-rh");
  window.lancarToast(`Bem-vindo(a), ${nome}!`, "success");
  window.renderizarTudo();
};

window.deslogarRHMock = function () {
  sessionStorage.removeItem("teleflow_rh_session");
  rhSessao = null;
  window.irPara("tela-login");
};

window.trocarAbaAdmin = function (aba) {
  document.querySelectorAll(".admin-tab").forEach(t => t.classList.toggle("active", t.dataset.tab === aba));
  document.querySelectorAll(".admin-tab-content").forEach(c => c.classList.remove("active"));
  document.getElementById(`admin-aba-${aba}`)?.classList.add("active");
  window.renderizarTudo();
  if (aba === "manutencao") atualizarPreviewLimpeza();
};

window.forcarLogoutMonitorAdmin = function (monitorId, monitorNome) {
  if (!confirm(`Forçar desconexão desta sessão de ${monitorNome}?`)) return;
  window.removerItem("monitores_online", monitorId);
  window.lancarToast(`Sessão de ${monitorNome} desconectada.`, "info");
};

window.enviarNotificacaoAdminMock = function () {
  const tipo  = document.getElementById("admin-notif-tipo")?.value || "info";
  const categoria = document.getElementById("admin-notif-categoria")?.value || obterCategoriasMural()[0]?.id || "informativos_internos";
  const titulo = document.getElementById("admin-notif-titulo")?.value.trim() || "Comunicado";
  const msg   = document.getElementById("admin-notif-msg")?.value.trim();
  if (!msg) { window.lancarToast("Escreva uma mensagem.", "danger"); return; }
  if (msg.length > 600) { window.lancarToast("Mensagem muito longa (máx. 600).", "danger"); return; }

  const notif = {
    id: "N-" + Date.now() + "-" + Math.floor(1000 + Math.random() * 9000),
    tipo, categoria, titulo, mensagem: msg,
    timestamp: Date.now(),
    autor: "Administração",
  };
  localDB.notificacoes.push(notif);
  window.salvarItem("notificacoes", notif);
  document.getElementById("admin-notif-msg").value = "";
  document.getElementById("admin-notif-titulo").value = "";
  window.lancarToast("Comunicado transmitido a todos os operadores.", "success");
};

window.removerNotificacaoAdmin = function (id) {
  if (!confirm("Remover este comunicado para todos os operadores?")) return;
  localDB.notificacoes = localDB.notificacoes.filter(n => n.id !== id);
  window.removerItem("notificacoes", id);
};

// --------------------------------------------------------------------------
// EXPORT JSON + LIMPEZA MANUAL (admin)
// --------------------------------------------------------------------------
function inicioDoDiaTs() { const d = new Date(); d.setHours(0,0,0,0); return d.getTime(); }

function calcularLimiteTimestamp(periodo) {
  const agora = Date.now();
  if (periodo === "hoje")   return inicioDoDiaTs();
  if (periodo === "semana") return agora - 7  * 24 * 60 * 60 * 1000;
  if (periodo === "mes")    return agora - 30 * 24 * 60 * 60 * 1000;
  return 0; // "tudo"
}

function filtrarCasosPorPeriodo(periodo, base = listaCasos()) {
  const limite = calcularLimiteTimestamp(periodo);
  return base.filter(c => (c.timestamp || 0) >= limite);
}

// --------------------------------------------------------------------------
// BUSCA "AVULSA" NO FIREBASE, IGNORANDO O CASOS_LIMITE (300)
// --------------------------------------------------------------------------
// A sincronização em tempo real (`fbLimitToLast(CASOS_LIMITE)`) só carrega os
// 300 casos mais recentes — suficiente para o dia a dia, mas insuficiente
// para a limpeza: se o histórico total ultrapassar 300, casos concluídos
// mais antigos nunca aparecem no preview nem são apagados por ela, embora
// continuem existindo (e ocupando espaço) no Firebase. Por isso, a limpeza
// faz uma consulta única e direta ao banco, por fora do listener em tempo
// real, só no momento em que o admin realmente pede (nunca em segundo
// plano) — assim não pesa no uso normal do app.
async function buscarCasosParaLimpeza(periodo) {
  const casosRef = window.fbRef(window.fbDB, "teleflow_sandbox/casos");
  const limite = calcularLimiteTimestamp(periodo);
  const consulta = limite > 0
    ? window.fbQuery(casosRef, window.fbOrderByChild("timestamp"), window.fbStartAt(limite))
    : casosRef; // "tudo": sem filtro, precisa mesmo trazer o histórico inteiro
  const snap = await window.fbGet(consulta);
  const v = snap.val();
  return v ? Object.entries(v).map(([key, val]) => ({ ...val, id: val.id || key })) : [];
}

window.exportarRelatorioJSON = function () {
  const periodo = document.getElementById("report-periodo")?.value || "hoje";
  const casos = filtrarCasosPorPeriodo(periodo);
  if (!casos.length) { window.lancarToast("Sem dados no período selecionado.", "warning"); return; }

  const payload = {
    geradoEm: new Date().toISOString(),
    periodo, totalCasos: casos.length,
    casos: casos.map(c => ({
      id: c.id, operador: c.operador, pa: c.pa,
      titulo: c.titulo, descricao: c.descricao,
      monitorDirecionado: c.monitorDirecionado || null,
      direcionadoEm: c.direcionadoEm || null,
      monitorAtendente: c.monitorAtendente || null,
      status: c.status, respostaFeedback: c.respostaFeedback || null,
      criadoEm: c.timestamp ? new Date(c.timestamp).toISOString() : null,
      concluidoEm: c.concluidoEm ? new Date(c.concluidoEm).toISOString() : null,
    })),
  };

  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `suppaciente_casos_${periodo}_${new Date().toISOString().slice(0,10)}.json`;
  document.body.appendChild(a); a.click(); a.remove();
  URL.revokeObjectURL(url);
  window.lancarToast(`Download iniciado: ${casos.length} casos.`, "success");
};

window.apagarConcluidosAdmin = async function () {
  const periodo = document.getElementById("limpeza-periodo")?.value || "hoje";
  const btn = document.querySelector('button[onclick="apagarConcluidosAdmin()"]');
  if (btn) { btn.disabled = true; btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Consultando o banco...'; }

  const todos = await buscarCasosParaLimpeza(periodo);
  const alvos = todos.filter(c => c.status === "Concluído");

  if (btn) { btn.disabled = false; btn.innerHTML = '<i class="fa-solid fa-eraser"></i> Apagar concluídos do período'; }

  if (alvos.length === 0) {
    window.lancarToast("Nenhum caso concluído encontrado nesse período.", "warning");
    return;
  }
  const labelPeriodo = {
    hoje: "concluídos hoje",
    semana: "concluídos nos últimos 7 dias",
    mes: "concluídos nos últimos 30 dias",
    tudo: "TODOS os concluídos do histórico",
  }[periodo];

  const ok = confirm(
    `Apagar ${alvos.length} caso(s) ${labelPeriodo}?\n\n` +
    `Apenas casos com status "Concluído" serão removidos.\n` +
    `Pendentes e em tratativa NÃO serão tocados.\n\n` +
    `Esta busca consulta o banco inteiro, então inclui também casos ` +
    `concluídos antigos que não aparecem na fila do monitor.\n\n` +
    `Esta ação não pode ser desfeita.`
  );
  if (!ok) return;

  const idsApagar = alvos.map(c => c.id);
  idsApagar.forEach(id => delete localDB.casos[id]);
  window.removerVarios("casos", idsApagar);
  window.lancarToast(`${idsApagar.length} caso(s) concluído(s) apagado(s).`, "success");
  atualizarPreviewLimpeza();
};

async function atualizarPreviewLimpeza() {
  const cont = document.getElementById("limpeza-preview");
  if (!cont) return;
  const periodo = document.getElementById("limpeza-periodo")?.value || "hoje";

  cont.innerHTML = `<div style="color:var(--text-muted); padding:10px; font-style:italic;"><i class="fa-solid fa-spinner fa-spin"></i> Consultando o banco...</div>`;

  const todos = await buscarCasosParaLimpeza(periodo);
  const alvos = todos.filter(c => c.status === "Concluído");
  const pendentesNoPeriodo = todos.filter(c => c.status !== "Concluído").length;

  // Se o admin já trocou de período enquanto essa consulta corria, descarta
  // o resultado velho e não pisa no preview mais recente.
  if (document.getElementById("limpeza-periodo")?.value !== periodo) return;

  cont.innerHTML = `
    <div class="limpeza-preview-grid">
      <div class="limpeza-stat danger">
        <span class="limpeza-stat-label">Serão apagados</span>
        <span class="limpeza-stat-value">${alvos.length}</span>
        <span class="limpeza-stat-sub">casos concluídos</span>
      </div>
      <div class="limpeza-stat safe">
        <span class="limpeza-stat-label">Permanecem intactos</span>
        <span class="limpeza-stat-value">${pendentesNoPeriodo}</span>
        <span class="limpeza-stat-sub">pendentes / em tratativa</span>
      </div>
    </div>`;
}

// --------------------------------------------------------------------------
// MODAL DETALHE DO CASO
// --------------------------------------------------------------------------
window.abrirModalCaso = function (id) {
  const caso = buscarCaso(id);
  if (!caso) return;
  idCasoModalAberto = id;
  const modal = document.getElementById("modal-detalhe-caso");
  if (!modal) return;

  document.getElementById("modal-titulo-caso").innerText = caso.titulo;
  document.getElementById("modal-descricao-caso").innerText = caso.descricao;
  document.getElementById("modal-op-pa").innerHTML =
    `<i class="fa-solid fa-headset"></i> Operador: <strong>${escapeHtml(caso.operador)}</strong> (PA ${escapeHtml(caso.pa)}) · <strong>Criado:</strong> ${new Date(caso.timestamp).toLocaleString('pt-BR',{hour:'2-digit',minute:'2-digit', day:'2-digit', month:'2-digit'})}`;
  document.getElementById("modal-direcionamento").innerHTML = caso.monitorDirecionado
    ? `<i class="fa-solid fa-arrow-turn-up"></i> <strong>Direcionado:</strong> ${escapeHtml(caso.monitorDirecionado)}${caso.direcionadoEm ? ' · ' + new Date(caso.direcionadoEm).toLocaleTimeString('pt-BR',{hour:'2-digit',minute:'2-digit'}) : ''}`
    : "";

  const areaTratativa = document.getElementById("modal-area-tratativa");
  const areaResposta = document.getElementById("modal-area-resposta-concluida");
  const inputFeedback = document.getElementById("modal-input-feedback");
  const btnFinalizar = document.getElementById("modal-btn-finalizar");

  // Mostra área de tratativa para QUALQUER monitor logado quando o caso
  // estiver Em Verificação — assim Monitor B pode finalizar caso de A.
  if (caso.status === "Em Verificação" && monitorSessao) {
    areaTratativa.style.display = "block";
    areaResposta.style.display = "none";
    inputFeedback.value = "";
    btnFinalizar.onclick = function () {
      const txt = inputFeedback.value.trim();
      if (!txt) { window.lancarToast("Insira o parecer técnico para encerrar.", "danger"); return; }
      window.concluirCasoMonitorMock(id, txt);
      window.fecharModalCaso();
    };
  } else if (caso.status === "Concluído") {
    areaTratativa.style.display = "none";
    areaResposta.style.display = "block";
    areaResposta.innerHTML =
      `<strong><i class="fa-solid fa-user-shield"></i> Solucionado por ${escapeHtml(caso.monitorAtendente)}:</strong>` +
      `<p style="margin-top:8px;">${nl2br(caso.respostaFeedback)}</p>`;
  } else {
    areaTratativa.style.display = "none";
    areaResposta.style.display = "none";
  }

  window.atualizarApenasTempoEStatusModal();
  modal.classList.add("open");
};

window.fecharModalCaso = function () {
  document.getElementById("modal-detalhe-caso")?.classList.remove("open");
  idCasoModalAberto = null;
};

window.copiarConteudoCasoModal = function () {
  if (!idCasoModalAberto) return;
  const caso = buscarCaso(idCasoModalAberto);
  if (!caso) return;
  const conteudo = `${caso.titulo}\n\n${caso.descricao}`;
  const btn = document.querySelector(".btn-icon-copy");
  const okVisual = () => {
    if (!btn) return;
    const html = btn.innerHTML;
    btn.classList.add("copiado");
    btn.innerHTML = '<i class="fa-solid fa-check"></i>';
    setTimeout(() => { btn.classList.remove("copiado"); btn.innerHTML = html; }, 1600);
  };
  if (navigator.clipboard?.writeText) {
    navigator.clipboard.writeText(conteudo).then(() => {
      window.lancarToast("Conteúdo copiado para a área de transferência.", "success");
      okVisual();
    }).catch(() => fallbackCopiar(conteudo, okVisual));
  } else {
    fallbackCopiar(conteudo, okVisual);
  }
};

function fallbackCopiar(texto, cb) {
  const ta = document.createElement("textarea");
  ta.value = texto;
  ta.style.position = "fixed"; ta.style.opacity = "0";
  document.body.appendChild(ta);
  ta.select();
  try { document.execCommand("copy"); window.lancarToast("Conteúdo copiado.", "success"); cb && cb(); }
  catch (e) { window.lancarToast("Não foi possível copiar.", "danger"); }
  ta.remove();
}

window.atualizarApenasTempoEStatusModal = function () {
  if (!idCasoModalAberto) return;
  const caso = buscarCaso(idCasoModalAberto);
  const el = document.getElementById("modal-timer-status");
  if (!caso || !el) return;
  const horaCriacao = new Date(caso.timestamp).toLocaleString('pt-BR',{hour:'2-digit',minute:'2-digit', day:'2-digit', month:'2-digit'});
  const tempoLabel = formatTempoDecorrido(caso.timestamp);
  let badge = "";
  if (caso.status === "Pendente")       badge = `<span class="badge warning">Aguardando (${tempoLabel} · ${horaCriacao})</span>`;
  if (caso.status === "Em Verificação") badge = `<span class="badge info">Em tratativa por ${escapeHtml(caso.monitorAtendente)} (${tempoLabel} · ${horaCriacao})</span>`;
  if (caso.status === "Concluído")      badge = `<span class="badge success">Solucionado (${horaCriacao})</span>`;
  el.innerHTML = badge;
};

// --------------------------------------------------------------------------
// RENDERIZAÇÃO PRINCIPAL
// --------------------------------------------------------------------------
window.renderizarTudo = function () {
  window.atualizarSelectsCategoriaMural();
  renderizarContatosChat();
  if (monitorSessao && document.getElementById("tela-mural-monitor")?.classList.contains("active")) {
    window.renderizarQuadroMonitor();
  }
  const min = (t) => Math.floor((Date.now() - t) / 60000);
  const monitoresAtivos = getMonitoresAtivosUnicos();
  const casos = listaCasos();

  // 1. Monitores online (operador)
  const gridMonitores = document.getElementById("grid-monitores-online");
  if (gridMonitores && operadorSessao) {
    if (monitoresAtivos.length === 0) {
      gridMonitores.innerHTML =
        `<div style="grid-column:1/-1; color:var(--text-muted); font-size:0.85rem; font-style:italic;">Nenhum monitor conectado no momento. Suas requisições entram na fila global.</div>`;
    } else {
      gridMonitores.innerHTML = monitoresAtivos.map(m => {
        const indisp = m.status !== "Disponível";
        return `
          <div class="monitor-status-card ${indisp ? 'np' : 'disp'}">
            <span class="person-avatar" aria-hidden="true">${escapeHtml((m.nome || "?").charAt(0).toUpperCase())}</span>
            <span class="monitor-status-copy">
              <strong>${escapeHtml(m.nome)}${indisp ? ' (Indisponível)' : ''}</strong>
              <span><i class="fa-solid fa-circle"></i> ${indisp ? 'Indisponível' : 'Disponível'}</span>
            </span>
          </div>`;
      }).join("");
    }
  }

  // 2. Sino
  window.renderizarSino();
  if (document.getElementById("tela-mural")?.classList.contains("active")) window.renderizarMural();

  // 3. Chamado do RH (modal obrigatório, se houver algo pendente pra minha PA)
  window.verificarAvisosRHPendentes();
  window.verificarAvisosMonitorPendentes();

  // 3a. Roteiros rápidos (operador)
  if (operadorSessao) renderizarRoteirosOperador();

  // 3b. Alerta presencial / botão
  const boxAlertaOp = document.getElementById("alerta-suporte-operador");
  const btnChamarMon = document.getElementById("btn-chamar-monitor");
  if (operadorSessao) {
    const alerta = localDB.alertas_pa.find((a) => a.pa === operadorSessao.pa);
    if (alerta && boxAlertaOp) {
      boxAlertaOp.style.display = "block";
      boxAlertaOp.className = "emergency-item";
      if (alerta.status === "Aguardando") {
        boxAlertaOp.innerHTML =
          `<div><i class="fa-solid fa-spinner fa-spin" style="color:var(--warning);"></i> <strong>Chamado presencial ativo:</strong> aguardando monitor na PA ${escapeHtml(alerta.pa)}.</div>
           <button class="btn-back" style="margin:0;" onclick="cancelarAlertaPresencialOperadorMock('${escapeHtml(alerta.id)}')">Cancelar</button>`;
      } else {
        boxAlertaOp.style.borderLeftColor = "var(--success)";
        boxAlertaOp.innerHTML =
          `<div><i class="fa-solid fa-user-check" style="color:var(--success);"></i> <strong>Monitor a caminho:</strong> ${escapeHtml(alerta.monitorAtendente)} se deslocando até sua PA.</div>`;
        if (!alertasPaCaminhoNotificados.has(alerta.id)) {
          alertasPaCaminhoNotificados.add(alerta.id);
          window.lancarNotificacaoVisualOperadorCaminho(`${alerta.monitorAtendente} está a caminho da sua PA.`);
        }
      }
      if (btnChamarMon) btnChamarMon.style.display = "none";
    } else {
      if (boxAlertaOp) boxAlertaOp.style.display = "none";
      if (btnChamarMon) btnChamarMon.style.display = "inline-flex";
    }
  }

  // 4. Chamados do operador
  const listaOp = document.getElementById("lista-casos-operador");
  if (listaOp && operadorSessao) {
    const meus = casos.filter((c) => c.operador === operadorSessao.nome);
    listaOp.innerHTML = "";
    if (meus.length === 0) {
      listaOp.innerHTML = `<div style="grid-column:1/-1; color:var(--text-muted); padding:14px; text-align:center;">Você não realizou transmissões hoje.</div>`;
    } else {
      meus.forEach((c) => {
        const card = document.createElement("div");
        const prio = getPrioridadeInfo(c.timestamp, c.status);
        card.className = `case-card ${c.status === "Concluído" ? "card-concluido" : ""}${prio.classe ? " " + prio.classe : ""}`;
        let badge = "", acoes = "";
        if (c.status === "Pendente") {
          badge = `<span class="badge warning">Aguardando</span>`;
          acoes = `<div class="card-actions-row">
            <button class="btn-secondary" onclick="event.stopPropagation(); editarCasoOperadorMock('${escapeHtml(c.id)}')"><i class="fa-solid fa-pen"></i> Editar</button>
            <button class="btn-danger" onclick="event.stopPropagation(); cancelarCasoOperadorMock('${escapeHtml(c.id)}')"><i class="fa-solid fa-trash"></i> Cancelar</button>
          </div>`;
        } else if (c.status === "Em Verificação") {
          badge = `<span class="badge info">Em suporte por ${escapeHtml(c.monitorAtendente)}</span>`;
          // Operador pode editar mesmo em verificação (apenas título/desc/direcionamento).
          acoes = `<div class="card-actions-row">
            <button class="btn-secondary" onclick="event.stopPropagation(); editarCasoOperadorMock('${escapeHtml(c.id)}')"><i class="fa-solid fa-pen"></i> Editar</button>
          </div>`;
        } else {
          badge = `<span class="badge success">Solucionado</span>`;
        }
        const labelDir = c.monitorDirecionado
          ? `<div class="tag-monitor-direcionado"><i class="fa-solid fa-arrow-turn-up"></i> ${escapeHtml(c.monitorDirecionado)}${c.direcionadoEm ? ' · ' + new Date(c.direcionadoEm).toLocaleTimeString('pt-BR',{hour:'2-digit',minute:'2-digit'}) : ''}</div>` : "";
        // Preview em linha corrida (sem <br>), igual ao layout antigo (Imagem 1).
          card.innerHTML = `
            <div class="card-top-info"><span>${escapeHtml(c.id)}</span> ${badge}</div>
            <div class="card-meta">
              <span><i class="fa-regular fa-calendar"></i> ${formatDataCriacao(c.timestamp)}</span>
              ${c.status !== "Concluído" ? `<span><i class="fa-regular fa-clock"></i> ${formatTempoDecorrido(c.timestamp)}</span>` : ''}
              ${prio.label ? `<span class="priority-pill ${prio.classe}">${prio.label}</span>` : ''}
            </div>
            <h4>${escapeHtml(c.titulo)}</h4>
            <p class="desc-truncada">${inlineTexto(c.descricao)}</p>
            ${labelDir}${acoes}`;
        card.addEventListener("click", (e) => {
          if (e.target.closest(".card-actions-row")) return;
          window.abrirModalCaso(c.id);
        });
        listaOp.appendChild(card);
      });
    }
  }

  // 5. Emergências (monitor)
  const painelEm = document.getElementById("painel-emergencias");
  const listaEm = document.getElementById("lista-emergencias");
  if (painelEm && listaEm) {
    if (localDB.alertas_pa.length === 0) {
      painelEm.style.display = "none";
    } else {
      painelEm.style.display = "block";
      listaEm.innerHTML = localDB.alertas_pa.map(a =>
        a.status === "Aguardando"
          ? `<div class="emergency-item">
               <div>🚨 <strong>PA ${escapeHtml(a.pa)}</strong> — ${escapeHtml(a.operador)} aguarda suporte (${min(a.timestamp)}m)</div>
               <button onclick="atenderAlertaPresencialMock('${escapeHtml(a.id)}')" class="btn-success"><i class="fa-solid fa-person-walking-arrow-right"></i> Prestar suporte</button>
             </div>`
          : `<div class="emergency-item" style="border-left-color:var(--success);">
               <div><i class="fa-solid fa-check-double" style="color:var(--success);"></i> ${escapeHtml(a.monitorAtendente)} em atendimento na PA ${escapeHtml(a.pa || "?")}.</div>
               <button onclick="concluirAlertaPresencialMock('${escapeHtml(a.id)}')" class="btn-secondary"><i class="fa-solid fa-circle-check"></i> Finalizar</button>
             </div>`
      ).join("");
    }
  }

  // 6. Fila / arquivo (monitor)
  if (monitorSessao) renderizarRoteirosMonitor();
  const listaFila = document.getElementById("lista-casos-monitor");
  const listaArq = document.getElementById("lista-casos-concluidos-monitor");
  const countArq = document.getElementById("count-arquivados");
  const statPend = document.getElementById("stat-pendentes");
  const statConcl = document.getElementById("stat-concluidos");
  const statTratativa = document.getElementById("stat-tratativa");

  const termo = document.getElementById("search-input")?.value.toLowerCase() || "";
  const filDir = document.getElementById("filter-direcionamento")?.value || "Todos";
  const filSt = document.getElementById("filter-status")?.value || "Todos";
  const filPri = document.getElementById("filter-prioridade")?.value || "Todas";

  if (listaFila && listaArq) {
    listaFila.innerHTML = ""; listaArq.innerHTML = "";
    let totalPend = 0, totalConcl = 0;
    let totalTratativa = 0;
    casos.forEach((c) => {
      if (c.status === "Pendente") totalPend++;
      if (c.status === "Concluído") totalConcl++;
      const matchBusca =
        (c.operador || "").toLowerCase().includes(termo) ||
        (c.titulo || "").toLowerCase().includes(termo) ||
        (c.descricao || "").toLowerCase().includes(termo) ||
        String(c.pa || "").includes(termo) ||
        (c.id || "").toLowerCase().includes(termo);
      const matchDir = filDir !== "Meus" || !monitorSessao
        ? true
        : (c.monitorDirecionado === monitorSessao.nome || c.monitorAtendente === monitorSessao.nome);
        if (matchBusca && matchDir && c.status !== "Concluído") {
    totalTratativa++;
  }
      const matchSt = filSt === "Todos" ? true : c.status === filSt;
      const matchPri = filPri === "Todas" ? true : getPrioridadeInfo(c.timestamp, c.status).label === filPri;
      if (!matchBusca || !matchDir || !matchSt || !matchPri) return;

      const card = document.createElement("div");
      const prio = getPrioridadeInfo(c.timestamp, c.status);
      card.className = `case-card ${c.status === "Concluído" ? "card-concluido" : ""}${prio.classe ? " " + prio.classe : ""}`;
      let badge = "", acao = "";
      if (c.status === "Pendente") {
        badge = `<span class="badge warning">Pendente</span>`;
        acao = `<button class="btn-success" onclick="event.stopPropagation(); atenderCasoMonitorMock('${escapeHtml(c.id)}')"><i class="fa-solid fa-handshake-angle"></i> Assumir tratativa</button>`;
      } else if (c.status === "Em Verificação") {
        const souEu = monitorSessao && c.monitorAtendente === monitorSessao.nome;
        badge = `<span class="badge info">${souEu ? "Sob sua análise" : "Com " + escapeHtml(c.monitorAtendente)}</span>`;
        // Qualquer monitor pode abrir e finalizar — botão sempre como "Responder & finalizar".
        acao = monitorSessao
          ? `<button class="btn-secondary" onclick="event.stopPropagation(); abrirModalCaso('${escapeHtml(c.id)}')"><i class="fa-solid fa-folder-open"></i> Responder &amp; finalizar</button>`
          : `<button class="btn-secondary" onclick="event.stopPropagation(); abrirModalCaso('${escapeHtml(c.id)}')"><i class="fa-solid fa-folder-open"></i> Visualizar</button>`;
      } else {
        badge = `<span class="badge success">Solucionado</span>`;
        acao = `<button class="btn-secondary" onclick="event.stopPropagation(); abrirModalCaso('${escapeHtml(c.id)}')"><i class="fa-solid fa-eye"></i> Rever</button>`;
      }
      const labelDir = c.monitorDirecionado
        ? `<div class="tag-monitor-direcionado ${monitorSessao && c.monitorDirecionado === monitorSessao.nome ? "destacado" : ""}"><i class="fa-solid fa-user-tag"></i> ${escapeHtml(c.monitorDirecionado)}${c.direcionadoEm ? ' · ' + new Date(c.direcionadoEm).toLocaleTimeString('pt-BR',{hour:'2-digit',minute:'2-digit'}) : ''}</div>` : "";
      card.innerHTML = `
        <div class="card-top-info"><strong>PA ${escapeHtml(c.pa)} • ${escapeHtml(c.operador)}</strong> ${badge}</div>
        <div class="card-meta">
          <span><i class="fa-regular fa-calendar"></i> ${formatDataCriacao(c.timestamp)}</span>
          ${c.status !== "Concluído" ? `<span><i class="fa-regular fa-clock"></i> ${formatTempoDecorrido(c.timestamp)}</span>` : ''}
          ${prio.label ? `<span class="priority-pill ${prio.classe}">${prio.label}</span>` : ''}
        </div>
        <h4>${escapeHtml(c.titulo)}</h4>
        <p class="desc-truncada">${inlineTexto(c.descricao)}</p>
        ${labelDir}${acao}`;
      card.addEventListener("click", (e) => {
        if (e.target.closest("button")) return;
        window.abrirModalCaso(c.id);
      });
      if (c.status === "Concluído") listaArq.appendChild(card);
      else listaFila.appendChild(card);
    });

    if (statPend) statPend.innerText = totalPend;
    if (statConcl) statConcl.innerText = totalConcl;
    if (countArq) countArq.innerText = listaArq.children.length;
    if (statTratativa) statTratativa.innerText = totalTratativa;
    if (!listaFila.children.length) {
      listaFila.innerHTML = `<div style="grid-column:1/-1; color:var(--text-muted); padding:24px; text-align:center; font-style:italic;">Nenhum chamado ativo na fila atende aos filtros definidos.</div>`;
    }
    if (!listaArq.children.length) {
      listaArq.innerHTML = `<div style="grid-column:1/-1; color:var(--text-muted); padding:16px; text-align:center; font-style:italic;">Nenhum caso solucionado listado aqui.</div>`;
    }
  }

  // 7. Admin
  if (adminSessao && document.getElementById("tela-admin")?.classList.contains("active")) {
    renderizarAdminMonitores();
    renderizarAdminNotificacoes();
    renderizarRelatorios();
  }

  // 8. RH
  if (rhSessao && document.getElementById("tela-rh")?.classList.contains("active")) {
    renderizarOperadoresOnlineRH();
    renderizarListaAvisosRH();
  }
};

function renderizarOperadoresOnlineRH() {
  const cont = document.getElementById("grid-operadores-online-rh");
  if (!cont) return;
  const ativos = getOperadoresAtivosUnicos();
  if (ativos.length === 0) {
    cont.innerHTML = `<div style="grid-column:1/-1; color:var(--text-muted); font-size:0.85rem; font-style:italic;">Nenhum operador conectado no momento.</div>`;
    return;
  }
  cont.innerHTML = ativos.map(o => `
      <div class="monitor-status-card clickable${Number(o.pa) === Number(operadorSelecionadoRHPa) ? ' selecionado' : ''}" data-pa="${escapeHtml(o.pa)}" data-nome="${escapeHtml(o.nome)}" onclick="preencherChamadoRHComOperador(this)">
      <span class="person-avatar" aria-hidden="true">${escapeHtml((o.nome || "?").charAt(0).toUpperCase())}</span>
      <span class="monitor-status-copy">
        <strong>${escapeHtml(o.nome)}</strong>
        <span><i class="fa-solid fa-circle"></i> PA ${escapeHtml(o.pa)}</span>
      </span>
      </div>`).join("");
}

window.preencherChamadoRHComOperador = function (el) {
  operadorSelecionadoRHPa = el.dataset.pa;
  const inputPa = document.getElementById("rh-aviso-pa");
  const inputNome = document.getElementById("rh-aviso-operador");
  inputPa.value = el.dataset.pa;
  inputNome.value = el.dataset.nome;
  inputPa.readOnly = true;
  inputNome.readOnly = true;
  document.getElementById("btn-limpar-selecao-rh").style.display = "inline-flex";
  renderizarOperadoresOnlineRH();
};

window.limparSelecaoOperadorRH = function () {
  operadorSelecionadoRHPa = null;
  const inputPa = document.getElementById("rh-aviso-pa");
  const inputNome = document.getElementById("rh-aviso-operador");
  inputPa.value = "";
  inputNome.value = "";
  inputPa.readOnly = false;
  inputNome.readOnly = false;
  document.getElementById("btn-limpar-selecao-rh").style.display = "none";
  renderizarOperadoresOnlineRH();
  inputPa.focus();
};

function renderizarListaAvisosRH() {
  const cont = document.getElementById("rh-lista-avisos");
  if (!cont) return;
  if (localDB.avisos_rh.length === 0) {
    cont.innerHTML = `<div style="color:var(--text-muted); padding:10px; text-align:center; font-style:italic;">Nenhum chamado enviado ainda.</div>`;
    return;
  }
  cont.innerHTML = localDB.avisos_rh.map(a => {
    const confirmado = a.status === "Confirmado";
    return `
    <div class="notif-history-item ${confirmado ? "success" : "warning"}">
      <div>
        <strong>${confirmado ? '<i class="fa-solid fa-circle-check"></i> Confirmado' : '<i class="fa-solid fa-spinner fa-spin"></i> Pendente'}
          · PA ${escapeHtml(a.pa)}${a.operador ? ' · ' + escapeHtml(a.operador) : ''}:</strong>
        ${a.mensagem ? nl2br(a.mensagem) : '<em>(sem observação)</em>'}
        <div class="nh-time">
          Enviado em ${new Date(a.timestamp).toLocaleString("pt-BR")}
          ${confirmado ? ' · confirmado em ' + new Date(a.confirmadoEm).toLocaleString("pt-BR") : ''}
        </div>
      </div>
      ${!confirmado ? `<button onclick="cancelarAvisoRHMock('${escapeHtml(a.id)}')"><i class="fa-solid fa-trash"></i> Cancelar</button>` : ''}
    </div>`;
  }).join("");
}

// --------------------------------------------------------------------------
// RENDERS DO ADMIN
// --------------------------------------------------------------------------
function renderizarAdminMonitores() {
  const cont = document.getElementById("admin-lista-monitores");
  if (!cont) return;
  const agora = Date.now();
  if (localDB.monitores_online.length === 0) {
    cont.innerHTML = `<div style="grid-column:1/-1; color:var(--text-muted); padding:14px; text-align:center; font-style:italic;">Nenhuma sessão de monitor conectada.</div>`;
    return;
  }
  cont.innerHTML = localDB.monitores_online.map(m => {
    const segundosOff = m.lastSeen ? Math.round((agora - m.lastSeen) / 1000) : null;
    const ativo = !m.lastSeen || (agora - m.lastSeen) < HEARTBEAT_EXPIRACAO;
    const indisp = m.status === "Não Perturbe";
    const badgeStatus = !ativo
      ? `<span class="badge danger">Fantasma (${segundosOff}s sem sinal)</span>`
      : indisp
        ? `<span class="badge danger">Indisponível</span>`
        : `<span class="badge success">Disponível</span>`;
    return `
      <div class="admin-monitor-card">
        <div class="am-top">
          <div><div class="am-name">${escapeHtml(m.nome)}</div>
            <div class="am-meta">Sessão: ${escapeHtml(m.sessionId || m.id)} · Último sinal: ${m.lastSeen ? new Date(m.lastSeen).toLocaleTimeString("pt-BR") : "—"}</div>
          </div>
          ${badgeStatus}
        </div>
        <div class="am-actions">
          <button class="btn-danger" data-monitor-id="${escapeHtml(m.id)}" data-monitor-nome="${escapeHtml(m.nome)}" onclick="forcarLogoutMonitorAdmin(this.dataset.monitorId, this.dataset.monitorNome)">
            <i class="fa-solid fa-power-off"></i> Forçar desconexão desta sessão
          </button>
        </div>
      </div>`;
  }).join("");
}

function renderizarAdminNotificacoes() {
  const cont = document.getElementById("admin-lista-notificacoes");
  if (!cont) return;
  const ordenadas = [...localDB.notificacoes].sort((a,b) => b.timestamp - a.timestamp);
  if (ordenadas.length === 0) {
    cont.innerHTML = `<div style="color:var(--text-muted); padding:10px; text-align:center; font-style:italic;">Nenhum comunicado ativo.</div>`;
    return;
  }
  cont.innerHTML = ordenadas.map(n => {
    const tipo = (n.tipo || "info").replace(/[^a-z]/gi, "");
    return `
    <div class="notif-history-item ${tipo}">
      <div>
        <strong>${tipo.toUpperCase()}${n.titulo ? ' · ' + escapeHtml(n.titulo) : ''}:</strong> ${nl2br(n.mensagem)}
        <div class="nh-time">${new Date(n.timestamp).toLocaleString("pt-BR")}</div>
      </div>
      <button onclick="removerNotificacaoAdmin('${escapeHtml(n.id)}')"><i class="fa-solid fa-trash"></i> Remover</button>
    </div>`;
  }).join("");
}

window.renderizarRelatorios = function () {
  const periodo = document.getElementById("report-periodo")?.value || "semana";
  const casos = filtrarCasosPorPeriodo(periodo);

  const total = casos.length;
  const concl = casos.filter(c => c.status === "Concluído").length;
  const pend  = casos.filter(c => c.status === "Pendente").length;
  const emVer = casos.filter(c => c.status === "Em Verificação").length;
  const statsBox = document.getElementById("report-stats-gerais");
  if (statsBox) {
    statsBox.innerHTML = `
      <div class="stat-box-compact"><span class="stat-label-compact">Total</span><span class="stat-value-compact">${total}</span></div>
      <div class="stat-box-compact"><span class="stat-label-compact">Concluídos</span><span class="stat-value-compact" style="color:var(--success);">${concl}</span></div>
      <div class="stat-box-compact"><span class="stat-label-compact">Em tratativa</span><span class="stat-value-compact" style="color:var(--info);">${emVer}</span></div>
      <div class="stat-box-compact"><span class="stat-label-compact">Pendentes</span><span class="stat-value-compact" style="color:var(--warning);">${pend}</span></div>
    `;
  }

  const porMonitor = {};
  casos.forEach(c => {
    if (!c.monitorAtendente) return;
    if (!porMonitor[c.monitorAtendente]) porMonitor[c.monitorAtendente] = { total: 0, concluidos: 0, emTratativa: 0, somaMin: 0, qtdComTempo: 0 };
    const ref = porMonitor[c.monitorAtendente];
    ref.total++;
    if (c.status === "Concluído") {
      ref.concluidos++;
      if (c.concluidoEm && c.timestamp) {
        ref.somaMin += Math.round((c.concluidoEm - c.timestamp) / 60000);
        ref.qtdComTempo++;
      }
    }
    if (c.status === "Em Verificação") ref.emTratativa++;
  });

  const tabela = document.getElementById("report-tabela-monitores");
  if (tabela) {
    const linhas = Object.entries(porMonitor).sort((a,b) => b[1].concluidos - a[1].concluidos);
    if (linhas.length === 0) {
      tabela.innerHTML = `<div class="empty-cell" style="padding:24px;">Nenhum monitor atendeu chamados no período selecionado.</div>`;
    } else {
      tabela.innerHTML = `
        <table class="report-table">
          <thead><tr>
            <th class="col-monitor">Monitor</th>
            <th class="col-num">Atendidos</th>
            <th class="col-num">Concluídos</th>
            <th class="col-num">Em tratativa</th>
            <th class="col-num">Tempo médio</th>
          </tr></thead>
          <tbody>
            ${linhas.map(([nome, s]) => `
              <tr>
                <td class="col-monitor"><strong>${escapeHtml(nome)}</strong></td>
                <td class="col-num">${s.total}</td>
                <td class="col-num" style="color:var(--success);">${s.concluidos}</td>
                <td class="col-num" style="color:var(--info);">${s.emTratativa}</td>
                <td class="col-num">${s.qtdComTempo ? Math.round(s.somaMin / s.qtdComTempo) + " min" : "—"}</td>
              </tr>`).join("")}
          </tbody>
        </table>`;
    }
  }
};

// --------------------------------------------------------------------------
// ENTER NOS LOGINS
// --------------------------------------------------------------------------
function ligarEnter(el, fn) {
  if (!el) return;
  el.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); fn(); } });
}

// --------------------------------------------------------------------------
// INICIALIZAÇÃO
// --------------------------------------------------------------------------
window.addEventListener("DOMContentLoaded", () => {
  if (typeof window.inicializarSincronismoFirebase === "function") {
    window.inicializarSincronismoFirebase();
  }

  ligarEnter(document.getElementById("op-nome"),            () => window.iniciarSessaoOperadorMock());
  ligarEnter(document.getElementById("op-pa"),              () => window.iniciarSessaoOperadorMock());
  ligarEnter(document.getElementById("monitor-nome-login"), () => window.loginMonitorMock());
  ligarEnter(document.getElementById("monitor-senha-login"),() => window.loginMonitorMock());
  ligarEnter(document.getElementById("admin-senha-login"),  () => window.loginAdminMock());
  ligarEnter(document.getElementById("rh-nome-login"),      () => window.loginRHMock());
  ligarEnter(document.getElementById("rh-senha-login"),     () => window.loginRHMock());

  document.getElementById("limpeza-periodo")?.addEventListener("change", atualizarPreviewLimpeza);

  document.addEventListener("pointerdown", prepararAudioChat, { once: true });
  document.addEventListener("keydown", prepararAudioChat, { once: true });
  document.getElementById("chat-contact-search")?.addEventListener("input", renderizarContatosChat);
  document.getElementById("chat-input")?.addEventListener("input", atualizarDigitandoChat);

  ["caso-descricao", "editar-caso-descricao"].forEach(id => {
    const ta = document.getElementById(id);
    if (ta) {
      autoResizeTextarea(ta);
      ta.addEventListener("input", function () { autoResizeTextarea(this); });
    }
  });

  document.getElementById("modal-detalhe-caso")?.addEventListener("click", (e) => {
    if (e.target.id === "modal-detalhe-caso") window.fecharModalCaso();
  });
  document.getElementById("modal-editar-caso")?.addEventListener("click", (e) => {
    if (e.target.id === "modal-editar-caso") window.fecharModalEdicaoCaso();
  });
  document.getElementById("modal-roteiros")?.addEventListener("click", (e) => {
    if (e.target.id === "modal-roteiros") window.fecharModalRoteiros();
  });
  document.getElementById("modal-enviar-aviso-monitor")?.addEventListener("click", (e) => {
    if (e.target.id === "modal-enviar-aviso-monitor") window.fecharFormularioAvisoMonitor();
  });

  if (operadorSessao) {
    document.getElementById("txt-op-nome").innerText = operadorSessao.nome;
    document.getElementById("txt-op-pa").innerText = `PA ${operadorSessao.pa}`;
    document.getElementById("form-identificacao").style.display = "none";
    document.getElementById("area-operador").style.display = "block";
    iniciarHeartbeat();
    window.irPara("tela-operador");
    window.alternarChat(true);
  }

  if (monitorSessao) {
    document.getElementById("txt-nome-monitor-logado").innerHTML =
      `<i class="fa-solid fa-user-shield"></i> Monitor conectado: <strong>${escapeHtml(monitorSessao.nome)}</strong>`;
    const optDisp = document.getElementById("status-opt-disp");
    const optNp = document.getElementById("status-opt-np");
    if (optDisp) optDisp.className = monitorSessao.status === "Disponível" ? "status-opt active-disp" : "status-opt";
    if (optNp)   optNp.className   = monitorSessao.status === "Não Perturbe" ? "status-opt active-np" : "status-opt";

    aposFirebaseCarregar(() => {
      window.salvarItem("monitores_online", {
        id: monitorSessao.id, sessionId: monitorSessao.sessionId,
        nome: monitorSessao.nome, status: monitorSessao.status, lastSeen: Date.now(),
      });
    });
    iniciarHeartbeat();
    window.irPara("tela-monitor");
    window.alternarChat(true);
  }

  if (adminSessao) window.irPara("tela-admin");

  if (rhSessao) {
    document.getElementById("txt-nome-rh-logado").innerHTML =
      `<i class="fa-solid fa-id-badge"></i> RH conectado: <strong>${escapeHtml(rhSessao.nome)}</strong>`;
    window.irPara("tela-rh");
  }

  window.renderizarTudo();
});
