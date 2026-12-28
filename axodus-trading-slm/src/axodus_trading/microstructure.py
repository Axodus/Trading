"""Explicit Decimal conventions for anonymous, closed fixture inputs."""
from decimal import Decimal, ROUND_HALF_EVEN, localcontext

D = Decimal
BPS = D(10000)


def dec(x):
    if isinstance(x, bool):
        raise ValueError("boolean is not a numeric observation")
    y = D(str(x))
    if not y.is_finite():
        raise ValueError("non-finite observation")
    return y


def out(x):
    return format(x.quantize(D(".000001"), rounding=ROUND_HALF_EVEN).normalize(), "f")


def levels(values, reverse):
    v = [(dec(p), dec(q)) for p, q in values]
    if not v or any(p <= 0 or q <= 0 for p, q in v):
        raise ValueError("missing side or non-positive price/quantity")
    prices = [p for p, _ in v]
    if len(set(prices)) != len(prices) or prices != sorted(prices, reverse=reverse):
        raise ValueError("levels must be ordered and unique")
    return v


def book_metrics(bids, asks, target_order_usd, side, quote_to_usd):
    """Calculate a hypothetical quote-budget sweep. Quote parity is explicit."""
    if side not in {"BUY", "SELL"}:
        raise ValueError("unsupported sweep side")
    with localcontext() as ctx:
        ctx.prec = 42
        b, a = levels(bids, True), levels(asks, False)
        if a[0][0] <= b[0][0]:
            raise ValueError("locked or crossed snapshot")
        fx, target = dec(quote_to_usd), dec(target_order_usd)
        if fx <= 0 or target <= 0:
            raise ValueError("invalid FX or target")
        mid = (b[0][0] + a[0][0]) / 2
        spread = (a[0][0] - b[0][0]) / mid * BPS
        bb, aa = [sum(q for _, q in s[:5]) for s in (b, a)]
        depth = sum(p*q*fx for p, q in b+a if abs(p-mid) <= mid / 100)
        remaining, size = target / fx, D(0)
        for p, q in (a if side == "BUY" else b):
            cost = min(remaining, p*q)
            size += cost / p
            remaining -= cost
            if remaining == 0:
                break
        slip = None
        if remaining == 0:
            avg = target / fx / size
            slip = ((avg-mid) if side == "BUY" else (mid-avg)) / mid * BPS
        return {"spread_bps": out(spread), "obi_top5": out((bb-aa)/(bb+aa)),
                "depth_1pct_usd": out(depth), "estimated_slippage_bps": None if slip is None else out(slip),
                "full_depth": slip is not None, "target_order_usd": out(target), "sweep_side": side}


def indicators(daily_closes, bar_volumes):
    """RSI Wilder 14; five daily simple returns, population stdev, no annualization."""
    with localcontext() as ctx:
        ctx.prec = 42
        c, v = list(map(dec, daily_closes)), list(map(dec, bar_volumes))
        if len(c) < 15 or len(v) < 21 or min(c) <= 0 or min(v) < 0:
            raise ValueError("insufficient or invalid closed series")
        dif = [b-a for a, b in zip(c, c[1:])]
        avg = lambda s: sum(s, D(0)) / len(s)
        gain, loss = avg([max(d, 0) for d in dif[:14]]), avg([max(-d, 0) for d in dif[:14]])
        for d in dif[14:]:
            gain, loss = (13*gain + max(d, 0))/14, (13*loss + max(-d, 0))/14
        rsi = 50 if gain == loss == 0 else 100 if loss == 0 else 100 - 100/(1+gain/loss)
        returns = [y/x-1 for x, y in zip(c[-6:-1], c[-5:])]
        mu = avg(returns)
        baseline = avg(v[-21:-1])
        return {"rsi_14": out(D(rsi)), "volatility_5d_pct": out(avg([(x-mu)**2 for x in returns]).sqrt()*100),
                "volume_ratio": None if baseline == 0 else out(v[-1]/baseline)}
