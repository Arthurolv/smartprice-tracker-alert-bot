import { formatPrice } from "./price-chart.js";

function inputToCents(value) {
  const match = value.trim().match(/^(\d{1,8})(?:[,.](\d{1,2}))?$/);
  if (!match) return null;
  const cents = Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
  return cents <= 2_147_483_647 ? cents : null;
}

async function requestJson(url, options = {}) {
  const response = await fetch(url, options);
  const data = await response.json();
  if (!response.ok) {
    throw new Error(typeof data.detail === "string" ? data.detail : "Não foi possível concluir a solicitação.");
  }
  return data;
}

export function setupSteamSearch(isWatched, onWatch) {
  const panel = document.getElementById("steam-search");
  const toggle = document.getElementById("open-steam-search");
  const searchForm = document.getElementById("store-search-form");
  const query = document.getElementById("store-query");
  const searchStatus = document.getElementById("steam-status");
  const results = document.getElementById("steam-results");
  const watchForm = document.getElementById("watch-form");
  const target = document.getElementById("watch-target");
  const targetLabel = document.getElementById("target-label");
  const watchStatus = document.getElementById("watch-status");
  const searchButton = searchForm.querySelector("button");
  const watchButton = watchForm.querySelector("button");
  let selected = null;
  let matches = [];

  function notice(element, message) {
    element.textContent = message;
    element.hidden = !message;
  }

  function renderResults() {
    results.replaceChildren(...matches.map((game) => {
      const row = document.createElement("li");
      const details = document.createElement("div");
      const name = document.createElement("strong");
      const price = document.createElement("span");
      name.textContent = game.name;
      price.textContent = game.price_cents == null ? "Sem preço publicado" : formatPrice(game.price_cents);
      details.append(name, price);
      row.append(details);
      if (isWatched(game.app_id)) {
        const status = document.createElement("span");
        status.textContent = "Já monitorado";
        row.append(status);
      } else if (game.price_cents != null) {
        const action = document.createElement("button");
        action.type = "button";
        action.className = "button";
        action.textContent = "Definir alvo";
        action.setAttribute("aria-label", `Definir alvo para ${game.name}`);
        action.addEventListener("click", () => {
          if (watchButton.disabled) return;
          selected = game;
          targetLabel.textContent = `Preço-alvo para ${game.name}`;
          watchForm.reset();
          notice(watchStatus, "");
          watchForm.hidden = false;
          target.focus();
        });
        row.append(action);
      }
      return row;
    }));
  }

  toggle.addEventListener("click", () => {
    panel.hidden = !panel.hidden;
    toggle.setAttribute("aria-expanded", String(!panel.hidden));
    if (!panel.hidden) query.focus();
  });

  searchForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const term = query.value.trim();
    if (term.length < 2) {
      notice(searchStatus, "Digite pelo menos dois caracteres.");
      return;
    }
    searchButton.disabled = true;
    watchForm.hidden = true;
    selected = null;
    results.replaceChildren();
    notice(searchStatus, "Buscando na Steam…");
    try {
      matches = await requestJson(`/api/v1/steam/search?${new URLSearchParams({ q: term })}`);
      renderResults();
      notice(searchStatus, matches.length ? "" : "Nenhum resultado na Steam. Confira o nome e tente novamente.");
    } catch (error) {
      notice(searchStatus, error.message || "Não foi possível pesquisar na Steam.");
    } finally {
      searchButton.disabled = false;
    }
  });

  watchForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const cents = inputToCents(target.value);
    if (cents == null) {
      notice(watchStatus, "Digite um valor em reais, como 150,00.");
      target.focus();
      return;
    }
    const game = selected;
    searchButton.disabled = true;
    watchButton.disabled = true;
    notice(watchStatus, "Cadastrando e consultando o preço…");
    try {
      const product = await requestJson("/api/v1/products", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ app_id: game.app_id, target_cents: cents }),
      });
      onWatch(product);
      renderResults();
      watchForm.hidden = true;
      notice(searchStatus, `${product.name} adicionado com preço-alvo de ${formatPrice(product.target_cents)}.`);
      query.focus();
    } catch (error) {
      notice(watchStatus, error.message || "Não foi possível cadastrar o jogo.");
    } finally {
      searchButton.disabled = false;
      watchButton.disabled = false;
    }
  });
}
