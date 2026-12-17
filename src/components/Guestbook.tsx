import {useEffect,useLayoutEffect,useRef,useState} from 'react';
import type {KeyboardEvent,PointerEvent} from 'react';
import {BookOpen,ChevronLeft,ChevronRight,Heart,Leaf,Loader2,Pause,PenLine,Play,RotateCcw} from 'lucide-react';
import {paginateMessages} from './guestbookPagination';
import type {GuestbookMessage,GuestbookPage,MessagePart} from './guestbookPagination';
import './guestbook.css';

interface GuestbookProps {
  messages: readonly GuestbookMessage[];
  loading: boolean;
  failed: boolean;
  more: boolean;
  writing: boolean;
  onWrite: () => void;
  onLoadMore: () => void;
}

interface BookLayout {
  pages: GuestbookPage[];
  index: number;
}

interface PageTurn {
  direction: 'next' | 'previous';
  front?: GuestbookPage;
  back?: GuestbookPage;
  frontNumber: number;
  backNumber: number;
}

const dateFormat = new Intl.DateTimeFormat('fr-FR', {timeZone:'Africa/Dakar',day:'numeric',month:'long'});

function signature(part?: MessagePart) {
  if (!part) return {name: '', date: '', dateTime: ''};
  if (part.end < part.message.body.length) return {name: 'Suite à la page suivante', date: '', dateTime: ''};
  const dateTime = part.message.created_at || '';
  const date = new Date(dateTime);
  return {
    name: part.message.author?.trim() || 'Anonyme',
    date: Number.isFinite(date.getTime()) ? dateFormat.format(date) : '',
    dateTime,
  };
}

function MessageArticle({part}: {part?: MessagePart}) {
  const byline = signature(part);
  return <article className="guestbook-entry">
    <p>{part?.message.body.slice(part.start,part.end)}</p>
    <div className="guestbook-byline">
      <span>{byline.name}</span>
      <time dateTime={byline.dateTime || undefined} hidden={!byline.date}>{byline.date}</time>
    </div>
  </article>;
}

function BookPage({parts,number,children}: {parts?: GuestbookPage;number?: number;children?: React.ReactNode}) {
  return <div className="guestbook-leaf">
    <div className="guestbook-running-head"><Heart size={11} aria-hidden="true"/> Alicia &amp; Jeff</div>
    <div className="guestbook-page-copy">
      {parts?.map(part=><MessageArticle key={part.message.id+'-'+part.start} part={part}/>)}
      {children}
    </div>
    <div className="guestbook-folio" aria-hidden="true">{number || ' '}</div>
  </div>;
}

function CoverContents() {
  return <>
    <Leaf className="guestbook-cover-leaf guestbook-cover-leaf-left" size={82} strokeWidth={.65} aria-hidden="true"/>
    <Leaf className="guestbook-cover-leaf guestbook-cover-leaf-right" size={82} strokeWidth={.65} aria-hidden="true"/>
    <span className="guestbook-cover-ornament" aria-hidden="true"><Heart size={19} strokeWidth={1.2}/></span>
    <p className="guestbook-names">Alicia <em>&amp;</em> Jeff</p>
    <time className="eyebrow guestbook-cover-date" dateTime="2026-12-18">18 décembre 2026</time>
    <h3>Notre livre d’or</h3>
    <p className="guestbook-dedication">Vos mots resteront gravés dans notre histoire.</p>
  </>;
}

export default function Guestbook({messages,loading,failed,more,writing,onWrite,onLoadMore}: GuestbookProps) {
  const shell = useRef<HTMLDivElement>(null);
  const probe = useRef<HTMLDivElement>(null);
  const reader = useRef<HTMLDivElement>(null);
  const coverButton = useRef<HTMLButtonElement>(null);
  const openedOnce = useRef(false);
  const swipe = useRef<{x:number;y:number;id:number} | null>(null);
  const [spread,setSpread] = useState(1);
  const [layout,setLayout] = useState<BookLayout>({pages:[],index:0});
  const [opened,setOpened] = useState(false);
  const [opening,setOpening] = useState(false);
  const [turn,setTurn] = useState<PageTurn | null>(null);
  const [playing,setPlaying] = useState(false);
  const [reducedMotion,setReducedMotion] = useState(()=>window.matchMedia('(prefers-reduced-motion: reduce)').matches);

  useEffect(()=>{
    const preference = window.matchMedia('(prefers-reduced-motion: reduce)');
    function updateMotion() {
      setReducedMotion(preference.matches);
      if (preference.matches) {
        setPlaying(false);
        setTurn(null);
        setOpening(false);
      }
    }
    function pauseWhenHidden() {
      if (document.hidden) setPlaying(false);
    }
    preference.addEventListener('change',updateMotion);
    document.addEventListener('visibilitychange',pauseWhenHidden);
    return ()=>{
      preference.removeEventListener('change',updateMotion);
      document.removeEventListener('visibilitychange',pauseWhenHidden);
    };
  },[]);

  useEffect(()=>{
    if (writing) setPlaying(false);
  },[writing]);

  useLayoutEffect(()=>{
    const root = shell.current;
    const copy = probe.current?.querySelector<HTMLDivElement>('.guestbook-page-copy');
    const article = copy?.querySelector('article');
    const body = article?.querySelector('p');
    const name = article?.querySelector('span');
    const date = article?.querySelector('time');
    if (!root || !copy || !article || !body || !name || !date) return;

    const uniqueMessages = Array.from(new Map(messages.map(message=>[message.id,message])).values());
    let lastWidth = -1;
    let lastHeight = -1;
    let active = true;
    function update(force=false) {
      if (!active || !root || !copy || !article || !body || !name || !date) return;
      const nextSpread = root.clientWidth >= 704 ? 2 : 1;
      if (nextSpread !== spread) {
        setSpread(nextSpread);
        return;
      }
      const {width,height} = copy.getBoundingClientRect();
      if (!width || !height || (!force && width===lastWidth && height===lastHeight)) return;
      lastWidth = width;
      lastHeight = height;
      const gap = parseFloat(getComputedStyle(copy).rowGap) || 0;
      const pages = paginateMessages(uniqueMessages,height-1,gap,part=>{
        const byline = signature(part);
        body.textContent = part.message.body.slice(part.start,part.end);
        name.textContent = byline.name;
        date.textContent = byline.date;
        date.hidden = !byline.date;
        return article.getBoundingClientRect().height;
      });
      setTurn(null);
      setLayout(current=>{
        const anchor = current.pages[current.index]?.[0];
        const match = anchor ? pages.findIndex(page=>page.some(part=>
          part.message.id===anchor.message.id && part.start<=anchor.start && (part.end>anchor.start || part.start===part.end))) : -1;
        const index = Math.max(0,match<0 ? Math.min(current.index,pages.length-1) : match);
        return {pages,index:Math.floor(index/spread)*spread};
      });
    }

    const observer = new ResizeObserver(()=>update());
    observer.observe(root);
    observer.observe(copy);
    const fontsLoaded = ()=>update(true);
    void document.fonts.ready.then(fontsLoaded);
    document.fonts.addEventListener('loadingdone',fontsLoaded);
    update();
    return ()=>{
      active = false;
      observer.disconnect();
      document.fonts.removeEventListener('loadingdone',fontsLoaded);
    };
  },[messages,spread]);

  useLayoutEffect(()=>{
    if (openedOnce.current) (opened ? reader.current : coverButton.current)?.focus({preventScroll:true});
  },[opened]);

  const {pages,index} = layout;
  const visible = pages.slice(index,index+spread);
  const canAdvance = index+spread<pages.length;
  const lastIndex = Math.max(0,Math.floor((pages.length-1)/spread)*spread);
  const wordCount = visible.flat().map(part=>part.message.body.slice(part.start,part.end)).join(' ').match(/\S+/gu)?.length ?? 0;
  const readingTime = Math.max(11_000,4_500+Math.ceil(wordCount/3.3)*1000);

  useEffect(()=>{
    if (!playing || !opened || writing || reducedMotion || document.hidden) return;
    if (!canAdvance) {
      setPlaying(false);
      return;
    }
    const timer = window.setTimeout(()=>{
      if (spread===2) setTurn({direction:'next',front:pages[index+1],back:pages[index+2],frontNumber:index+2,backNumber:index+3});
      else setTurn({direction:'next',front:pages[index],frontNumber:index+1,backNumber:index+2});
      setLayout(current=>({...current,index:index+spread}));
    },readingTime);
    return ()=>window.clearTimeout(timer);
  },[playing,opened,writing,reducedMotion,canAdvance,readingTime,spread,pages,index]);

  function goTo(target: number) {
    setPlaying(false);
    const next = Math.max(0,Math.min(lastIndex,target));
    if (next===index) return;
    if (!reducedMotion && Math.abs(next-index)===spread) {
      const forward = next>index;
      const front = spread===2 && forward ? index+1 : index;
      const back = spread===2 && !forward ? next+1 : next;
      setTurn({direction:forward?'next':'previous',front:pages[front],back:pages[back],frontNumber:front+1,backNumber:back+1});
    } else setTurn(null);
    setLayout(current=>({...current,index:next}));
  }

  function openBook() {
    openedOnce.current = true;
    setOpening(!reducedMotion);
    setOpened(true);
  }

  function restart() {
    goTo(0);
    setTurn(null);
    setOpening(false);
    setOpened(false);
  }

  function onKey(event: KeyboardEvent<HTMLDivElement>) {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const target = {ArrowLeft:index-spread,ArrowRight:index+spread,Home:0,End:lastIndex}[event.key];
    if (target===undefined) return;
    event.preventDefault();
    goTo(target);
  }

  function onPointerDown(event: PointerEvent<HTMLDivElement>) {
    setPlaying(false);
    if (event.pointerType==='touch' && event.isPrimary) {
      swipe.current = {x:event.clientX,y:event.clientY,id:event.pointerId};
      event.currentTarget.setPointerCapture(event.pointerId);
    }
  }

  function onPointerUp(event: PointerEvent<HTMLDivElement>) {
    const origin = swipe.current;
    swipe.current = null;
    if (!origin || origin.id!==event.pointerId) return;
    const dx = event.clientX-origin.x;
    const dy = event.clientY-origin.y;
    if (Math.abs(dx)>46 && Math.abs(dx)>Math.abs(dy)*1.4) goTo(index+(dx<0 ? spread : -spread));
  }

  const numbering = pages.length ? (visible.length>1 ? 'Pages '+(index+1)+' à '+(index+visible.length) : 'Page '+(index+1))+' sur '+pages.length : '';
  const blank = <div className="guestbook-blank"><Heart size={23} strokeWidth={1} aria-hidden="true"/><p>Avec amour,</p><span>Alicia &amp; Jeff</span></div>;

  return <div className="guestbook" ref={shell} data-spread={spread}>
    <div className="guestbook-measure" ref={probe} aria-hidden="true"><BookPage><MessageArticle/></BookPage></div>
    {!opened ? <div className="guestbook-cover">
      <CoverContents/>
      <button className="guestbook-open-button" type="button" ref={coverButton} onClick={openBook}><BookOpen size={16} aria-hidden="true"/> Ouvrir le livre d’or</button>
    </div> : <>
      <div className="guestbook-reader" ref={reader} tabIndex={0} role="region" aria-label="Pages du livre d’or" aria-keyshortcuts="ArrowLeft ArrowRight Home End" onKeyDown={onKey} onFocus={()=>setPlaying(false)} onPointerDown={onPointerDown} onPointerUp={onPointerUp} onPointerCancel={()=>{swipe.current=null;}}>
        <div className="guestbook-spread">
          <BookPage parts={visible[0]} number={visible.length ? index+1 : undefined}>
            {!visible.length && <div className="guestbook-empty">
              {loading ? <><Loader2 className="animate-spin" size={24} aria-hidden="true"/><p role="status">Chargement des messages…</p></> :
                failed ? <p>Le livre ne peut pas s’ouvrir pour le moment.</p> :
                  <><Heart size={25} strokeWidth={1} aria-hidden="true"/><h3>Le premier mot sera le vôtre.</h3><p>Une pensée, un souvenir, des vœux…</p></>}
            </div>}
          </BookPage>
          {spread===2 && <BookPage parts={visible[1]} number={visible[1] ? index+2 : undefined}>{!visible[1] && blank}</BookPage>}
        </div>
        {turn && <div className="guestbook-turn" data-direction={turn.direction} aria-hidden="true" key={turn.frontNumber+'-'+turn.backNumber} onAnimationEnd={()=>setTurn(null)}>
          <div className="guestbook-turn-front"><BookPage parts={turn.front} number={turn.front ? turn.frontNumber : undefined}>{!turn.front && blank}</BookPage></div>
          {spread===2 && <div className="guestbook-turn-back"><BookPage parts={turn.back} number={turn.back ? turn.backNumber : undefined}>{!turn.back && blank}</BookPage></div>}
        </div>}
        {opening && <div className="guestbook-cover guestbook-opening-cover" aria-hidden="true" onAnimationEnd={()=>setOpening(false)}><CoverContents/></div>}
      </div>
      <div className="guestbook-navigation">
        <button className="guestbook-icon-button" type="button" aria-label="Page précédente" disabled={index===0} onClick={()=>goTo(index-spread)}><ChevronLeft size={20} aria-hidden="true"/></button>
        <span className="guestbook-page-count" aria-live={playing?'off':'polite'} aria-atomic="true">{numbering || 'Livre ouvert'}</span>
        <button className="guestbook-icon-button" type="button" aria-label="Page suivante" disabled={!canAdvance} onClick={()=>goTo(index+spread)}><ChevronRight size={20} aria-hidden="true"/></button>
      </div>
    </>}
    <div className="guestbook-actions">
      <button className="button guestbook-write" type="button" onClick={()=>{setPlaying(false);onWrite();}}><PenLine size={15} aria-hidden="true"/> Laisser un mot aux mariés</button>
      {opened && <div className="guestbook-secondary">
        <button className="text-link" type="button" onClick={restart}><RotateCcw size={14} aria-hidden="true"/> Revenir au début</button>
        {pages.length>spread && !reducedMotion && <button className="text-link" type="button" onClick={()=>{
          if (playing) setPlaying(false);
          else {
            if (!canAdvance) goTo(0);
            setPlaying(true);
          }
        }}>{playing ? <Pause size={14} aria-hidden="true"/> : <Play size={14} aria-hidden="true"/>}{playing ? 'Mettre en pause' : 'Lecture automatique'}</button>}
        {more && <button className="text-link" type="button" disabled={loading} onClick={()=>{setPlaying(false);onLoadMore();}}>Lire les messages précédents</button>}
      </div>}
    </div>
  </div>;
}
