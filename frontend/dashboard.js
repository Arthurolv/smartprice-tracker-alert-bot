import { formatPrice, PriceChart } from "./price-chart.js";
import { setupSteamSearch } from "./steam-search.js";

const elements = Object.fromEntries([...document.querySelectorAll("[id]")].map((element) => [element.id, element]));
const setText = (id, text) => { elements[id].textContent = text; };
const formatDate = new Intl.DateTimeFormat("pt-BR", { timeZone: "UTC" });
const formatCollection = new Intl.DateTimeFormat("pt-BR", { day: "numeric", month: "short", timeZone: "UTC" });
const productsApi = "/api/v1/products";
const chart = new PriceChart(elements.chart, elements["chart-tooltip"]);
const state = { products: [], selected: null, detail: null, days: 30, filter: "all", detailsRequest: null, historyRequest: null };

async function fetchJson(url, signal) {
  const response = await fetch(url, { signal, headers: { Accept: "application/json" }, cache: "no-store" });
  if (!response.ok) throw new Error(String(response.status));
  return response.json();
}

function setControls(container, data, value) {
  for (const button of container.querySelectorAll("button")) {
    button.setAttribute("aria-pressed", String(button.dataset[data] === String(value)));
  }
}

function artwork(product) {
  return product.app_id > 3
    ? `https://cdn.cloudflare.steamstatic.com/steam/apps/${product.app_id}/header.jpg`
    : "";
}

function setImage(image, source) {
  image.hidden = !source;
  if (source) image.src = source;
  else image.removeAttribute("src");
}

function displayOverview() {
  const seen = state.products.filter((product) => product.current_price_cents != null);
  const last = seen.map((product) => product.observed_on).sort().at(-1);
  setText("product-count", state.products.length);
  setText("deal-count", seen.filter((product) => product.target_reached).length);
  setText("best-price", formatPrice(seen.length ? Math.min(...seen.map((product) => product.current_price_cents)) : null));
  setText("last-update", last ? `Última coleta em ${formatCollection.format(Date.parse(last))}` : "");
}

function fillWatchlist() {
  elements.games.replaceChildren(...state.products.map((product) => {
    const row = document.createElement("li");
    const button = document.createElement("button");
    button.type = "button";
    button.className = "game-option";
    button.dataset.appId = String(product.app_id);
    button.dataset.deal = String(product.target_reached);
    button.setAttribute("aria-pressed", "false");
    button.addEventListener("click", () => selectProduct(product));
    const thumbnail = document.createElement("span");
    thumbnail.className = "thumb";
    thumbnail.setAttribute("aria-hidden", "true");
    thumbnail.textContent = product.name.slice(0, 2).toUpperCase();
    const img = document.createElement("img");
    img.alt = "";
    img.addEventListener("error", () => { img.hidden = true; });
    setImage(img, artwork(product));
    thumbnail.append(img);
    const name = document.createElement("strong");
    name.textContent = product.name;
    const price = document.createElement("span");
    price.textContent = formatPrice(product.current_price_cents);
    button.append(thumbnail, name, price);
    row.append(button);
    return row;
  }));
}

function normalized(value) {
  return value.toLowerCase().normalize("NFD").replace(/\p{Diacritic}/gu, "");
}

function filterProducts() {
  const query = normalized(elements.search.value.trim());
  const matches = state.products.filter((product) =>
    normalized(product.name).includes(query) && (state.filter === "all" || product.target_reached)
  );
  for (const [index, product] of state.products.entries()) {
    elements.games.children[index].hidden = !matches.includes(product);
  }
  elements["filter-empty"].hidden = Boolean(matches.length);
  if (matches.length && !matches.some((product) => product.app_id === state.selected)) {
    selectProduct(matches[0]);
  }
}

function showProduct(product) {
  setText("game-name", product.name);
  setText("current-price", formatPrice(product.current_price_cents));
  setText("min-price", formatPrice(product.min_price_cents));
  setText("mean-price", formatPrice(product.mean_30d_cents));
  setText("target-price", formatPrice(product.target_cents));
  const tag = elements.classification;
  tag.hidden = !product.classification;
  tag.textContent = product.classification ?? "";
  tag.dataset.tone = ({ "Oferta Real": "offer", "Caro": "expensive" })[product.classification] ?? "normal";
}

function showChartStatus(text) {
  setText("chart-status", text);
  elements["chart-status"].hidden = !text;
}

function showHistory(history) {
  chart.setHistory(history, state.detail.target_cents);
  showChartStatus(history.points.length ? "" : "Nenhum preço observado neste período.");
  elements["price-table"].hidden = !history.points.length;
  const rows = history.points.map((point) => {
    const row = document.createElement("tr");
    for (const value of [formatDate.format(Date.parse(point.day)), formatPrice(point.price_cents), formatPrice(point.mean_30d_cents)]) {
      const cell = document.createElement("td");
      cell.textContent = value;
      row.append(cell);
    }
    return row;
  });
  elements["price-rows"].replaceChildren(...rows);
}

async function loadHistory() {
  if (!state.detail) return;
  state.historyRequest?.abort();
  const request = new AbortController();
  state.historyRequest = request;
  chart.setHistory(null);
  elements["price-table"].hidden = true;
  showChartStatus("Carregando histórico…");
  try {
    const history = await fetchJson(`${productsApi}/${state.selected}/history?days=${state.days}`, request.signal);
    if (!request.signal.aborted) showHistory(history);
  } catch {
    if (!request.signal.aborted) showChartStatus("Histórico indisponível. Selecione um período para tentar novamente.");
  }
}

async function selectProduct(product) {
  state.detailsRequest?.abort();
  state.historyRequest?.abort();
  const request = new AbortController();
  state.detailsRequest = request;
  state.selected = product.app_id;
  state.detail = null;
  setControls(elements.games, "appId", product.app_id);
  showProduct(product);
  setImage(elements.cover, artwork(product));
  elements["store-link"].hidden = !artwork(product);
  elements["store-link"].href = product.url;
  chart.setHistory(null);
  elements["price-table"].hidden = true;
  showChartStatus("Carregando histórico…");
  try {
    const detail = await fetchJson(`${productsApi}/${product.app_id}`, request.signal);
    if (request.signal.aborted) return;
    state.detail = detail;
    showProduct(detail);
    await loadHistory();
  } catch {
    if (!request.signal.aborted) showChartStatus("Dados indisponíveis. Selecione o jogo para tentar novamente.");
  }
}

async function loadDashboard() {
  elements.retry.hidden = true;
  elements["dashboard-status"].hidden = false;
  setText("dashboard-status", "Carregando os jogos monitorados…");
  try {
    state.products = await fetchJson(productsApi);
    displayOverview();
    if (!state.products.length) {
      setText("dashboard-status", "Nenhum jogo no histórico. Execute o coletor para começar.");
      return;
    }
    fillWatchlist();
    elements["dashboard-status"].hidden = true;
    elements.workspace.hidden = false;
    selectProduct(state.products[0]);
  } catch {
    setText("dashboard-status", "Histórico indisponível. Verifique se o banco do SmartPrice está configurado.");
    elements.retry.hidden = false;
  }
}

elements.cover.addEventListener("error", () => { elements.cover.hidden = true; });
elements.retry.addEventListener("click", loadDashboard);
elements.search.addEventListener("input", filterProducts);
elements.filters.addEventListener("click", (event) => {
  const { filter } = event.target.dataset;
  if (filter) {
    state.filter = filter;
    setControls(elements.filters, "filter", filter);
    filterProducts();
  }
});
elements.periods.addEventListener("click", (event) => {
  const days = Number(event.target.dataset.days);
  if (days) {
    state.days = days;
    setControls(elements.periods, "days", days);
    loadHistory();
  }
});
setupSteamSearch(
  (appId) => state.products.some((product) => product.app_id === appId),
  (product) => {
    state.products.push(product);
    state.products.sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));
    displayOverview();
    fillWatchlist();
    elements["dashboard-status"].hidden = true;
    elements.retry.hidden = true;
    elements.workspace.hidden = false;
    elements.search.value = "";
    state.filter = "all";
    setControls(elements.filters, "filter", state.filter);
    selectProduct(product);
    filterProducts();
  },
);
loadDashboard();
