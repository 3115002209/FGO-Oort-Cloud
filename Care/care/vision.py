"""CN 16:9 UI recognition. Coordinates of frames are 1600x900."""
from __future__ import annotations
from dataclasses import dataclass
from pathlib import Path

import cv2 as cv
import numpy as np

with np.load(Path(__file__).with_name("refs.npz"), allow_pickle=False) as _archive:
    REFS = {k:_archive[k] for k in _archive.files}
COORDS = dict(zip(REFS.pop("names"), REFS.pop("coords").tolist()))
from .numbers import np_rank, pair, under_cap, realigned_cap

def normal(a):
    if a is None or a.ndim!=3 or a.shape[2]!=3 or a.dtype!=np.uint8 or a.shape[1]*9!=a.shape[0]*16:
        raise RuntimeError("需要国服横屏 16:9 画面")
    if a.shape[1]==1600:
        return a
    return cv.resize(a,(1600,900),interpolation=cv.INTER_LINEAR)

def score(a,t):
    v=cv.matchTemplate(a,t,cv.TM_CCOEFF_NORMED)
    _,best,_,p=cv.minMaxLoc(v)
    return best,p

def find(a,key,margin=4,threshold=.83,rect=None):
    t=REFS[key]
    x,y,xx,yy=rect or COORDS[key]
    x=max(0,x-margin)
    y=max(0,y-margin)
    v,(i,j)=score(a[y:yy+margin,x:xx+margin],t)
    if v>=threshold:
        return x+i+t.shape[1]//2,y+j+t.shape[0]//2

def shows(a,*keys):
    return all(find(a,k) for k in keys)

def preview_ready(a, *, batch=None):
    if shows(a, "ready", "go", "gain"):
        return True
    if not shows(a, "go"):
        return False
    # After an enhancement the CH header can still ask for materials even
    # though auto-fill has populated a new batch. Require the bright ON
    # indicator and a fresh EXP bar segment, in addition to the caller's
    # independent full grid, portrait and confirmation checks.
    if screen(a) != "feed" or feed_fading(a):
        return False
    b,g,r = a[177:199,1308:1425].astype(np.int16).transpose(2,0,1)
    if not (shows(a, "ready") or np.count_nonzero((r>166)&(g>130)&(b<100)) >= 310):
        return False
    if _new_exp(a,batch=batch):
        return True
    edge = small_exp(a) if batch in (1,2,3,4) else None
    return edge is not None and (edge[1]-edge[0] <= 2) == (batch <= 2)


def small_exp(a):
    """Locate a small new strip bounded by the same filled and empty track."""
    if shows(a,"gain"):
        return None
    old=a[600:606,750:1008].astype(np.int16)
    new=a[600:606,1316:1574].astype(np.int16)
    b,g,r=new.transpose(2,0,1)
    green=np.flatnonzero(((g>190)&(g-r>45)&(g-b>100)).sum(0)>=5)
    if not 1<=len(green)<=4 or green[-1]-green[0]+1!=len(green):
        return None
    x,y=int(green[0]),int(green[-1])+1
    if x<5 or y>249:
        return None
    # Ignore the single antialiased transition pixel on each side.
    for strip in (old,new):
        b,g,r=strip[:,x-5:x-1].transpose(2,0,1)
        if not ((r>190)&(g>160)&(r>g)&(g-b>95)).all():
            return None
        grey=strip[:,y+1:y+5]
        if grey.min()<50 or grey.max()>135 or np.ptp(grey,axis=2).max()>16:
            return None
    # The normalized preview can straddle the old yellow edge by one
    # column. The next three must independently brighten over the old
    # empty track, with no change elsewhere or holes in the green strip.
    start=x
    if y-x==4 and not (new[:,x,1]-old[:,x,1]>65).all():
        b,g,r=old[:,x].T
        if not ((r>190)&(g>160)&(r>g)&(g-b>95)
                &(new[:,x,1]-g>20)&(r-new[:,x,2]>40)).all():
            return None
        start+=1
    if y-x>=3:
        if not (old[:,start:y].min()>40 and old[:,start:y].max()<155
                and np.ptp(old[:,start:y],axis=2).max()<65
                and (old[:,start:y,1]<145).all()):
            return None
    if (np.abs(new[:,:x-1]-old[:,:x-1]).mean()>5 or
            np.abs(new[:,y+1:]-old[:,y+1:]).mean()>5 or
            not (new[:,start:y,1]-old[:,start:y,1]>65).all()):
        return None
    return x,y


def _new_exp(a, *, batch=None):
    # At high levels a batch may grant EXP without a level up. Require a
    # contiguous new green segment over the previously empty grey track.
    before = a[600:606,750:1008].astype(np.int16)
    after = a[600:606,1316:1574].astype(np.int16)
    b,g,r = after.transpose(2,0,1)
    grey = (np.ptp(before,axis=2)<14) & (before.min(2)>45) & (before.max(2)<145)
    green = (g>172) & (g-r>34) & (g-b>70)
    # When EXP rolls over, CH can show the carry in orange at the left
    # of a full green track. At high levels the old gauge can already
    # reach the final two pixels. Require both the promotion badge and
    # the newly highlighted level, independently of the bar colours.
    if (green[:,254].sum()>=5 and (not green[:,0].any() or type(batch) is int and 1<=batch<=4)
            and _rollover_exp(a,before,after,green)):
        return True
    fresh = grey & green
    columns = np.flatnonzero(fresh.sum(0)>=5)
    if len(columns)<3 or np.any(np.diff(columns)!=1):
        return False
    end = int(columns[-1])+1
    if end < 256 and np.abs(after[:,end+1:]-before[:,end+1:]).mean()>9:
        # A level-up preview fills all 255 columns of the inner track.
        # Only its right bevel then differs from the empty track. Still
        # require freshly gained EXP above, a full bar and the level-up mark.
        return end == 255 and shows(a,"gain") and bool(np.all(green[:,:255].sum(0)>=5))
    return True


def _rollover_exp(a,before,after,green):
    if not find(a,"gain",threshold=.93):
        return False
    def highlighted(x):
        b,g,r=a[566:612,x:x+96].astype(np.int16).transpose(2,0,1)
        return np.count_nonzero((r>196)&(g>164)&(g-b>60))
    if highlighted(591)>15 or highlighted(1160)<100:
        return False
    b,g,r=before.transpose(2,0,1)
    gold=((r>184)&(g>158)&(r-g>8)&(g-b>86)).sum(0)>=5
    if green[:,0].any():
        # A small batch reaching the level cap can fill the very last
        # pixel without an orange carry. Require the whole gold prefix,
        # a neutral tail (allowing resampling), and a full green track
        # that visibly brightens that tail but stops at the right bevel.
        end=int(gold[:255].sum())
        tail=before[:,end:255]
        return bool(end in (253,254) and gold[:end].all()
                    and tail.min()>45 and tail.max()<145 and np.ptp(tail,axis=2).max()<24
                    and (green[:,:255].sum(0)>=5).all() and after[:,255:].max()<135
                    and (after[:,end:255,1]-tail[:,:,1]>50).all())
    b,g,r=after.transpose(2,0,1)
    orange=((r>185)&(g>90)&(g<180)&(r-g>62)&(g-b>50)).sum(0)>=5
    split=int(orange[:255].sum())
    return bool(3<=split<=252 and gold[:split].all() and
                orange[:split].all() and (green[:,split:255].sum(0)>=5).all())


def list_fading(a):
    """Correlation can already identify the list before its scrollbar fades in."""
    for key in ('feedTitle','choose'):
        x,y,r,b=COORDS[key]
        if a[y:b,x:r].mean() < .90*REFS[key].mean():
            return True
    return False


def feed_fading(a):
    """On a classified feed screen, both fixed headers dim during entry."""
    for key in ('feedTitle','again'):
        x,y,r,b=COORDS[key]
        if a[y:b,x:r].mean() >= .90*REFS[key].mean():
            return False
    return True

def refund_close(a):
    """Only the CN unused EXP/QP notice, never an upgrade confirmation."""
    point=find(a,'refundClose',threshold=.93)
    if point and find(a,'refundTitle',threshold=.93):
        return point

def _white_text(a):
    # Keep bright strokes and subtract the slowly changing background.
    white=a.min(axis=2)
    return cv.subtract(white,cv.GaussianBlur(white,(17,17),3.6))

_TAP_TEXT=_white_text(REFS['tap'])

def result_tap(a):
    """The prompt pulses over the servant art. Require the stable result text."""
    if not shows(a,'stats'):
        return None
    x,y,xx,yy=COORDS['stats']
    # Normalized template matches can see the stats through a modal overlay.
    if cv.absdiff(a[y:yy,x:xx],REFS['stats']).mean()>=20:
        return None
    point=find(a,'tap')
    if point:
        return point
    # The portrait extends under the first part of the level-cap title.
    # Match the fixed right-hand text and the actual tap prompt separately.
    x,y,xx,yy=COORDS['limit']
    offset=295
    title=a[y:yy,x+offset:xx]
    ref=REFS['limit'][:,offset:]
    if cv.absdiff(title,ref).mean()>=20 or score(title,ref)[0]<.90:
        return None
    x,y,xx,yy=COORDS['tap']
    if score(_white_text(a[y:yy,x:xx]),_TAP_TEXT)[0]>=.85:
        return (x+xx)//2,(y+yy)//2

def active_list_filter(a):
    """Only the orange filter button on the CH servant EXP picker."""
    if (screen(a)!='list' or not shows(a,'close','allClasses','status')
            or find(a,'filterOff')):
        return None
    x,y,r,b=COORDS['filterOff']
    hsv=cv.cvtColor(a[y:b,x:r],cv.COLOR_BGR2HSV)
    if cv.inRange(hsv,(4,155,155),(28,255,255)).mean()>255*.55:
        return (x+r)//2,(y+b)//2


def menu_close(a):
    """The CN enhancement menu, after both fixed controls have faded in."""
    if screen(a)!='menu':
        return None
    for key in ('menuTitle','close'):
        point=find(a,key)
        if not point:
            return None
        h,w=REFS[key].shape[:2]
        x,y=point[0]-w//2,point[1]-h//2
        if cv.absdiff(a[y:y+h,x:x+w],REFS[key]).mean()>=25:
            return None
    return point


def enhance_button(a):
    """Return the menu entry and whether it has finished fading in."""
    # 灵基再临(从者强化) contains the same text about 92px farther
    # right. Match only the centered standalone EXP menu label.
    point=find(a,'enhance',rect=(1138,119,1376,760))
    if not point:
        return None,False
    # Normalized correlation still matches an almost black transition frame.
    template=REFS['enhance']
    h,w=template.shape[:2]
    x,y=point[0]-w//2,point[1]-h//2
    ready=cv.absdiff(a[y:y+h,x:x+w],template).mean()<25
    return point,ready

def screen(a):
    if shows(a,'grailDlg','grailAsk','grailOk'): return 'grail_confirm'
    if shows(a,'feedDlg','ok'): return 'feed_confirm'
    if refund_close(a): return 'ember_refund'
    if result_tap(a): return 'result'
    if shows(a,'copyDetails','copyClose'): return 'servant_detail'
    if shows(a,'choose','feedTitle'): return 'list'
    if shows(a,'grailChoose','grailTitle'): return 'grail_list'
    if shows(a,'feedTitle'):
        if shows(a,'empty'): return 'empty'
        if shows(a,'again'): return 'feed'
    if shows(a,'grailTitle'):
        if shows(a,'grailEmpty','empty'): return 'grail_empty'
        if shows(a,'again'): return 'grail'
    if shows(a,'terminal') or shows(a,'synthesis'): return 'bar'
    if shows(a,'close','menuTitle'): return 'menu'
    if shows(a,'home','menu'): return 'home'
    return 'unknown'

def thumb(a):
    # Slider, independent of the displayed sort order or size of the collection.
    c=a[236:875,1258:1271].min(2).mean(1)>190
    sections=np.flatnonzero(np.diff(np.r_[False,c,False].astype(int))).reshape(-1,2)
    valid=[(i,j) for i,j in sections if j-i>30]
    if len(valid)!=1: raise RuntimeError("找不到完整的从者列表滚动条")
    i,j=valid[0]
    return int((i+j)//2+236),int(i+236),int(j+236)

@dataclass(frozen=True)
class Card:
    x:int
    y:int
    cap:int|None
    col:int
    unfinished:tuple[int,int]|None=None
    np_level:int|None=None


def detail_np(a):
    """The NP label moves with the ability panel. Require label, digit and /5."""
    if screen(a)!='servant_detail':
        return None
    strength,(_,y)=score(a[222:888,945:1074],REFS['npLabel'])
    y+=222
    if strength<.94 or score(a[y-5:y+37,1159:1213],REFS['npSuffix'])[0]<.94:
        return None
    digits=sorted((score(a[y-5:y+37,1141:1169],REFS[f'npDigit{i}'])[0],i)
                  for i in range(1,6))
    best,digit=digits[-1]
    if best>=.94 and best-digits[-2][0]>=.10:
        return digit

def row_positions(a):
    # Anchor rows on the gold 等级 label. Require groups, never single text matches.
    mat=cv.matchTemplate(a[217:871,90:1242],REFS["level"],cv.TM_CCOEFF_NORMED)
    ys,xs=np.where((mat>=cv.dilate(mat,np.ones((40,62),np.uint8))) & (mat>.54))
    rows=[]
    for y in sorted(set(ys.tolist())):
        m=abs(ys-y)<=2
        if sum(m)>=3:
            v=int(np.median(ys[m]))+225
            if not rows or v-rows[-1]>7: rows.append(v)
    if not rows or any(abs(b-a-177.78)>3 for a,b in zip(rows,rows[1:])):
        raise RuntimeError("从者等级行不连续")
    return rows

def grid(a):
    rows=[]
    by_np=shows(a,'copyNP')
    for y in row_positions(a):
        cards=[]
        # NP order moves the gold level pair to the bottom of the same card.
        top=y-113 if by_np else y
        for c in range(7):
            end=round(226.5+166.667*c)
            x=end-62
            # Empty cells on the last row contain only the flat blue background.
            body=a[top+5:min(top+76,900),x-55:x+55]
            if float(np.abs(cv.Laplacian(cv.cvtColor(body,cv.COLOR_BGR2GRAY),cv.CV_32F)).mean())<2:
                continue
            cap=pair(a,end,y)
            levels=under_cap(a,end,y) if cap is None else None
            if cap is None and levels is None:
                cap=realigned_cap(a,end,y)
            rank=np_rank(a,end,top) if by_np and top>=226 else None
            cards.append(Card(x,top+59,cap,c,levels,rank))
        if not cards or [v.col for v in cards]!=list(range(len(cards))):
            raise RuntimeError("从者列表存在未识别的空位")
        rows.append(cards)
    return rows

def grail_preview(a):
    # In CN every natural SSR in 90..98 goes up two levels. A three-digit cap
    # shifts the left digits and requires coins. Both checks must pass.
    if screen(a)!='grail' or not shows(a,'ready','go','finalAscended','required','singleCup','one'):
        return False
    if find(a,'hundred',threshold=.71) or not find(a,'ninety',margin=2,threshold=.87) or not find(a,'redNine',margin=2,threshold=.87):
        return False
    x,y,xx,yy=COORDS['noCoin']
    if np.mean(np.abs(a[y:yy,x:xx].astype(float)-REFS['noCoin']))>12:
        return False
    return True

def grail_confirm(a):
    return screen(a)=='grail_confirm' and shows(a,'cupConfirm','cupOne')
