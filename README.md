# SmartPrice Tracker & Alert Bot

[![Python 3.12](https://img.shields.io/badge/Python-3.12-3776AB?logo=python&logoColor=white)](https://www.python.org/downloads/)
[![SQLite](https://img.shields.io/badge/SQLite-hist%C3%B3rico-003B57?logo=sqlite&logoColor=white)](https://sqlite.org/)
[![GitHub Actions](https://img.shields.io/badge/GitHub_Actions-ETL_di%C3%A1rio-2088FF?logo=githubactions&logoColor=white)](.github/workflows/etl.yml)

Monitore jogos na Steam Brasil e descubra se o preço atual está baixo em relação ao histórico observado. O pipeline coleta preços em reais, valida os dados com Pandas, guarda uma observação por produto e dia no SQLite e gera gráficos com Matplotlib. Quando o preço atinge o alvo informado, o Discord recebe o link da loja, as estatísticas e o gráfico.

![Dashboard do SmartPrice mostrando o histórico de preços de Hades](docs/dashboard.jpg)

## Arquitetura

```mermaid
flowchart LR
    Config["Catálogo de App IDs e preços-alvo"] --> Steam["Extração · Steam Brasil"]
    Steam --> Pandas["Tratamento · Pandas"]
    Demo["Série fictícia · 90 dias"] --> Pandas
    Pandas --> SQLite[("SQLite · preços diários")]
    SQLite --> API["FastAPI · API de consulta"]
    API --> Dashboard["Dashboard · jogos e histórico"]
    SQLite --> Stats["Média móvel, mínimo e classificação"]
    Stats --> Plot["Matplotlib · PNG por produto"]
    Stats --> Target{"Preço no alvo?"}
    Plot --> Target
    Target -->|Sim · primeiro alerta do período| Discord["Discord · oferta e gráfico"]
    Discord -->|Confirmação| SQLite
```

## Estrutura

```text
.
├── .env.example
├── .github/
│   └── workflows/
│       └── etl.yml
├── .gitignore
├── config/
│   └── products.json
├── docs/
│   └── dashboard.jpg
├── frontend/
│   ├── index.html
│   ├── styles.css
│   ├── dashboard.js
│   ├── price-chart.js
│   └── steam-search.js
├── requirements.txt
├── requirements-api.txt
├── README.md
├── smartprice/
│   ├── __init__.py
│   ├── __main__.py       # CLI e orquestração
│   ├── analysis.py       # Média móvel, classificação e início do período de oferta
│   ├── api.py            # API de consulta aos preços e ao histórico
│   ├── reporting.py      # Gráfico e webhook Discord
│   ├── schema.sql        # Tabelas e chaves do SQLite
│   ├── sources.py        # Steam, catálogo e série fictícia
│   ├── storage.py        # Persistência e controle de entregas
│   └── transform.py      # Limpeza e validação com Pandas
├── charts/              # PNGs gerados
└── data/                # Bancos SQLite gerados
```

## Executar a demonstração

Use Python 3.12. A partir da raiz do projeto, no Windows (PowerShell):

```powershell
py -3.12 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
.\.venv\Scripts\python.exe -m smartprice --demo
```

Em Linux ou macOS:

```bash
python3.12 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
.venv/bin/python -m smartprice --demo
```

A demo cria 270 observações em `data/demo.sqlite3` na primeira execução e grava três gráficos em `charts/demo/`. Aventura Pixel aparece como **Oferta Real** a **R$ 29,90** e simula um alerta. Fazenda Solar ilustra **Preço Normal** e Corrida Lunar, **Caro**. A demonstração roda offline depois que as dependências estão instaladas e usa somente produtos fictícios, mesmo quando há um webhook configurado.

## Configurar a coleta real

1. Edite [config/products.json](config/products.json). O `app_id` é o número depois de `/app/` no endereço do jogo. O `target_cents` é o preço-alvo em centavos. Por exemplo, `1500` corresponde a **R$ 15,00**.
2. No Discord, abra **Configurações do servidor → Integrações → Webhooks**, crie um webhook de entrada e copie a URL. Use um canal de teste para a primeira execução.
3. Copie `.env.example` para `.env` e preencha `DISCORD_WEBHOOK_URL`. A URL dá acesso à publicação no canal e deve ficar fora do Git. Com a variável vazia, o pipeline coleta e gera os gráficos com o envio desativado.
4. Execute `python -m smartprice` no ambiente virtual. O histórico ficará em `data/prices.sqlite3` e os gráficos em `charts/steam/`. Os argumentos `--products`, `--db` e `--chart-dir` aceitam caminhos alternativos.

O coletor consulta o endpoint público da Steam Store para o Brasil, usa o preço efetivo em BRL e guarda apenas preços de compra publicados. Produtos indisponíveis ou respostas inválidas geram avisos e lacunas na série. Uma falha parcial gera código de saída 1 depois de processar os itens válidos. O endpoint da loja não possui contrato público de estabilidade. [Steam Store](https://store.steampowered.com/) · [Webhook do Discord](https://docs.discord.com/developers/resources/webhook#execute-webhook)

## Regras de análise e alerta

| Indicador | Regra |
| --- | --- |
| Média móvel de 30 dias | Média das observações válidas dos 30 dias corridos anteriores ao dia avaliado. Dias sem coleta ficam fora do cálculo. |
| Menor preço histórico | Menor valor registrado no banco para o produto, incluindo o preço atual. |
| Oferta Real | Preço atual pelo menos 15% abaixo da média, com pelo menos 7 observações anteriores na janela. |
| Caro | Preço atual pelo menos 10% acima da média, com pelo menos 7 observações anteriores na janela. |
| Preço Normal | Demais casos. Com menos de 7 observações, essa classificação é provisória. |

O gatilho do alerta é o preço-alvo, independentemente da classificação. A primeira observação igual ou abaixo do alvo abre um período elegível. O envio confirmado é registrado no SQLite. Uma observação acima do alvo encerra o período e habilita um novo alerta na próxima queda. Dias sem preço mantêm o último estado observado. Uma falha de envio permite uma nova tentativa enquanto o preço coletado continuar elegível. Se a entrega ocorrer e a confirmação ou a gravação se perder, uma reexecução pode repetir a mensagem.

O banco usa `products` para o catálogo observado, `price_history` para o instantâneo diário e `sent_alerts` para as entregas confirmadas. Uma nova coleta no mesmo dia atualiza a observação desse produto. O dia de referência usa o fuso `America/Sao_Paulo`.

## Executar o dashboard e a API

Na raiz do projeto, com o ambiente virtual ativo, instale as dependências da API e inicie o servidor:

```bash
python -m pip install -r requirements-api.txt
python -m uvicorn smartprice.api:app --reload
```

Abra o [dashboard](http://127.0.0.1:8000/) para buscar jogos, filtrar os que atingiram o preço-alvo e comparar o histórico de 7, 30 ou 90 dias. A [documentação interativa](http://127.0.0.1:8000/docs) permite testar as rotas. O mesmo servidor entrega a interface e a API.

Para adicionar outro jogo sem editar o catálogo, abra **Buscar na Steam** no dashboard local, pesquise pelo nome, selecione **Definir alvo** e informe quanto quer pagar. O painel salva o jogo e o primeiro preço no SQLite. Rode `python -m smartprice` para continuar a coleta local nesse banco. Se configurar `SMARTPRICE_DB_PATH` no `.env`, o dashboard e a coleta real usam esse caminho. O GitHub Actions coleta a partir do catálogo e do SQLite disponíveis no repositório. Os cadastros feitos no seu computador ficam no banco local.

A API usa `data/prices.sqlite3` por padrão. Para testar com dados fictícios, execute `python -m smartprice --demo` e configure `SMARTPRICE_DB_PATH=data/demo.sqlite3` no `.env` antes de iniciar o servidor. Se o arquivo SQLite estiver indisponível, as rotas de consulta retornam HTTP 503.

| Rota GET | Resposta |
| --- | --- |
| `/health` | Verifica se a API consegue consultar o banco. |
| `/api/v1/products` | Lista produtos com o último preço observado, a data e a situação do preço-alvo. |
| `/api/v1/steam/search?q=fc+27` | Busca no catálogo da Steam Brasil por nome. |
| `/api/v1/products/{app_id}` | Inclui a classificação, a média de 30 dias e o mínimo observado. |
| `/api/v1/products/{app_id}/history?days=30` | Série de preços diários e média móvel para os últimos 1 a 365 dias, contados a partir da última observação do produto. |

As respostas retornam valores em centavos e datas no formato `AAAA-MM-DD`. Na série diária, dias sem coleta ficam ausentes e a média é `null` quando falta histórico para calculá-la. Para integrar um frontend servido em outra origem, configure `SMARTPRICE_CORS_ORIGINS` com as URLs permitidas, separadas por vírgula. A coleta e os alertas são executados pelo pipeline diário.

O cadastro pelo painel usa `POST /api/v1/products` com `app_id` e `target_cents`. A rota exige o mesmo endereço local da interface e um jogo base com preço publicado em reais.

## Agendar com GitHub Actions

1. Publique o projeto no GitHub com o workflow na branch padrão.
2. Em **Settings → Secrets and variables → Actions**, adicione o secret `DISCORD_WEBHOOK_URL` para ativar os alertas.
3. Em **Actions → ETL diário → Run workflow**, use a opção de demonstração para conferir os PNGs e o SQLite nos artefatos. Para testar a coleta real, execute na branch padrão com a opção de demonstração desmarcada.
4. Confira o commit de atualização do histórico na branch padrão e os gráficos em **Artifacts** da execução real.

O cron roda diariamente às **09h17 de Brasília** (**12h17 UTC**), sujeito a atrasos do GitHub Actions. O workflow usa `contents: write` e grava `data/prices.sqlite3` na branch padrão para preservar o histórico entre runners. As regras da branch precisam permitir esse push. Em um repositório público, o banco também é público e contém o catálogo observado, os preços-alvo, o histórico e o registro de entregas. O webhook fica no secret do Actions. [Agendamentos do GitHub Actions](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule)
