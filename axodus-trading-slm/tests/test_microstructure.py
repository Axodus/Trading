from decimal import Decimal as D
import pytest
from axodus_trading.microstructure import book_metrics, indicators

def test_bid_ask_arithmetic_and_fx():
    # mid 100; $80 order at ask 101; both best levels within 1% inclusive.
    a=book_metrics([(99,3),(98,9)],[(101,1),(102,2)],80,"BUY",2)
    assert a=={"spread_bps":"200","obi_top5":"0.6","depth_1pct_usd":"796",
               "estimated_slippage_bps":"100","full_depth":True,"target_order_usd":"80","sweep_side":"BUY"}

@pytest.mark.parametrize("side",["BUY","SELL"])
def test_multilevel_sweep(side):
    b=[("99.9","1"),("99.7","2")]
    a=[("100.1","1"),("100.3","2")]
    result=book_metrics(b,a,400,side,1)
    assert not result["full_depth"] and result["estimated_slippage_bps"] is None
    r=book_metrics(b,a,200,side,1)
    # Independent exact harmonic-weighted quote sweep over base quantity.
    p1,p2=map(D,("100.1","100.3") if side=="BUY" else ("99.9","99.7"))
    exact=abs(D(200)/(1+(D(200)-p1)/p2)-100)*100
    assert abs(D(r["estimated_slippage_bps"])-exact)<=D(".0000005")

@pytest.mark.parametrize("b,a",[
    ([],[(101,2)]), ([(101,1)],[(101,2)]), ([(101,1)],[(100,2)]),
    ([(99,0)],[(101,2)]), ([(99,1),(99,2)],[(101,2)]),
    ([(98,1),(99,2)],[(101,2)]), ([(99,1)],[(102,2),(101,2)]),
    ([(99,1)],[(101,True)]), ([("nan",1)],[(101,2)])
])
def test_reject_invalid_books(b,a):
    with pytest.raises((ValueError,ArithmeticError)):
        book_metrics(b,a,10,"BUY",1)

def test_rsi_wilder_and_volume_excludes_current():
    assert indicators([100]*21,[2]*20+[7])=={"rsi_14":"50","volatility_5d_pct":"0","volume_ratio":"3.5"}
    assert indicators(range(100,121),[0]*21)["volume_ratio"] is None
    assert indicators(range(100,121),[1]*21)["rsi_14"]=="100"
    assert indicators(range(120,99,-1),[1]*21)["rsi_14"]=="0"
    c=[100,101]*10+[100]
    assert indicators(c,[1]*21)["volatility_5d_pct"]=="0.974945"
    with pytest.raises(ValueError):
        indicators([100]*14,[1]*21)
