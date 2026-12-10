const money = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
const shortMoney = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 2 });
const shortDate = new Intl.DateTimeFormat("pt-BR", { day: "2-digit", month: "2-digit", timeZone: "UTC" });
const dayMillis = 86_400_000;

export function formatPrice(cents) {
  return cents == null ? "—" : money.format(cents / 100);
}

export class PriceChart {
  constructor(canvas, tooltip) {
    this.canvas = canvas;
    this.context = canvas.getContext("2d");
    this.tooltip = tooltip;
    this.positions = [];
    this.history = null;
    new ResizeObserver(() => this.draw()).observe(canvas);
    canvas.addEventListener("pointermove", (event) => this.showPoint(event.offsetX));
    canvas.addEventListener("pointerleave", () => { tooltip.hidden = true; });
  }

  setHistory(history, target) {
    this.history = history;
    this.target = target;
    this.draw();
  }

  draw() {
    const { canvas, context: ctx, history, target } = this;
    const { clientWidth: width, clientHeight: height } = canvas;
    const scale = window.devicePixelRatio || 1;
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    this.positions = [];
    this.tooltip.hidden = true;
    if (!ctx || !width || !height || !history?.points.length) return;

    ctx.scale(scale, scale);
    const left = width > 480 ? 63 : 49;
    const right = width - 17;
    const top = 12;
    const bottom = height - 30;
    const points = history.points.map((point) => ({ ...point, time: Date.parse(point.day) }));
    const start = points[0].time;
    const end = points.at(-1).time;
    const daySpan = (end - start) / dayMillis;
    const values = points.flatMap(({ price_cents, mean_30d_cents }) => [price_cents, mean_30d_cents ?? price_cents]);
    const smallest = Math.min(target, ...values);
    const largest = Math.max(target, ...values);
    const stepScale = 10 ** Math.floor(Math.log10(Math.max((largest - smallest) / 3, 100)));
    const step = Math.ceil(Math.max((largest - smallest) / 3, 100) / stepScale) * stepScale;
    const min = Math.max(0, Math.floor(smallest / step) * step - step);
    const max = Math.ceil(largest / step) * step + step;
    const x = (time) => daySpan ? left + (time - start) / (end - start) * (right - left) : (left + right) / 2;
    const y = (value) => bottom - (value - min) / (max - min) * (bottom - top);

    ctx.font = "12px Segoe UI, system-ui, sans-serif";
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    ctx.fillStyle = "#a5aec1";
    for (let tick = min; tick <= max; tick += step) {
      ctx.strokeStyle = "#303648";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(left, y(tick));
      ctx.lineTo(right, y(tick));
      ctx.stroke();
      ctx.fillText(`R$ ${shortMoney.format(tick / 100)}`, left - 8, y(tick));
    }
    const tickCount = Math.min(daySpan + 1, width < 480 ? 4 : 6);
    for (let i = 0; i < tickCount; i += 1) {
      const time = start + Math.round(tickCount === 1 ? 0 : i * daySpan / (tickCount - 1)) * dayMillis;
      ctx.textAlign = i === tickCount - 1 && tickCount > 1 ? "right" : i === 0 && tickCount > 1 ? "left" : "center";
      ctx.fillText(shortDate.format(time), x(time), bottom + 17);
    }

    ctx.lineWidth = 1.5;
    ctx.strokeStyle = "#f2ba79";
    ctx.setLineDash([2, 5]);
    ctx.beginPath();
    ctx.moveTo(left, y(target));
    ctx.lineTo(right, y(target));
    ctx.stroke();

    const drawSeries = (field, color, dash, breakOnMissingDays) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = field === "price_cents" ? 2.5 : 1.8;
      ctx.setLineDash(dash);
      ctx.beginPath();
      let previous = null;
      for (const point of points) {
        if (point[field] == null) {
          previous = null;
          continue;
        }
        if (previous && (!breakOnMissingDays || point.time - previous.time === dayMillis)) {
          ctx.lineTo(x(point.time), y(point[field]));
        } else {
          ctx.moveTo(x(point.time), y(point[field]));
        }
        previous = point;
      }
      ctx.stroke();
    };
    drawSeries("mean_30d_cents", "#6ce6ac", [6, 5], false);
    drawSeries("price_cents", "#bdadff", [], true);

    ctx.fillStyle = "#bdadff";
    this.positions = points.map((point) => {
      const px = x(point.time);
      ctx.beginPath();
      ctx.arc(px, y(point.price_cents), points.length > 14 ? 2.2 : 3.2, 0, Math.PI * 2);
      ctx.fill();
      return { px, point };
    });
  }

  showPoint(cursorX) {
    if (!this.positions.length) return;
    const nearest = this.positions.reduce((best, point) =>
      Math.abs(point.px - cursorX) < Math.abs(best.px - cursorX) ? point : best
    );
    if (Math.abs(nearest.px - cursorX) > 32) {
      this.tooltip.hidden = true;
      return;
    }
    this.tooltip.textContent = `${shortDate.format(nearest.point.time)} · ${formatPrice(nearest.point.price_cents)}`;
    this.tooltip.hidden = false;
    this.tooltip.style.left = `${Math.max(0, Math.min(nearest.px, this.canvas.clientWidth - this.tooltip.offsetWidth))}px`;
  }
}
