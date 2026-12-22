import { Fragment, useEffect, useRef, useState } from 'react';
import { ArrowRight } from 'lucide-react';
import { searchPage, type Pin } from './api';
import { paletteOf } from './collections';
import { fmtDur } from './mediaUtil';
import { href, matureStore, showAiStore, signals, useStore, useVeiled } from './state';

/** Where it's from, whose it is, how big. Each part isolated: a right-to-left name mustn't reorder "1280 × 1707". */
export function Facts({ pin }: { pin: Pin }) {
  const parts = [pin.source, pin.creator && pin.creator !== pin.source ? pin.creator : '', pin.w && pin.h ? `${pin.w} × ${pin.h}` : '', pin.dur ? fmtDur(pin.dur) : ''].filter(Boolean);
  return (
    <span className="lb-facts">
      {parts.map((part, i) => (
        <Fragment key={i}>
          {i > 0 && ' · '}
          <bdi>{part}</bdi>
        </Fragment>
      ))}
    </span>
  );
}

/** Why For you picked it, and the way to say no. */
export function Why({ pin, onLess }: { pin: Pin; onLess: () => void }) {
  if (!pin.why) return null;
  return (
    <span className="lb-why">
      <span>{pin.why.k === 'taste' ? <>Because you like <bdi>{pin.why.l}</bdi></> : pin.why.k === 'near' ? <>Not far from <bdi>{pin.why.l}</bdi></> : 'Something different'}</span>
      <button className="linkish" onClick={onLess}>
        Less like this
      </button>
    </span>
  );
}

/** The picture's own colours: tap one to copy it. */
export function Swatches({ pin }: { pin: Pin }) {
  const [cols, setCols] = useState<string[]>([]);
  const [copied, setCopied] = useState<string | null>(null);
  useEffect(() => {
    if (pin.warn) return;
    let live = true;
    // after the picture itself: swiping past quickly costs nothing
    const t = setTimeout(() => void paletteOf([pin], 5).then((c) => live && setCols([...new Set(c)]), () => {}), 350);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [pin]);
  if (!cols.length) return null;
  return (
    <span className="lb-colours" role="group" aria-label="Colours">
      {cols.map((c) => (
        <button
          key={c}
          style={{ background: c }}
          title={copied === c ? 'Copied' : `Copy ${c.toUpperCase()}`}
          aria-label={`Copy ${c}`}
          onClick={() =>
            void navigator.clipboard?.writeText(c.toUpperCase()).then(() => {
              setCopied(c);
              setTimeout(() => setCopied(null), 1100);
            })
          }
        />
      ))}
      {copied && <span className="lb-copied" role="status">{copied.toUpperCase()} copied</span>}
    </span>
  );
}

const canCompare = (pin: Pin) => !pin.thread && !pin.app;

/** Pictures like this one: null while looking. Nothing is asked until the details stay on a picture for a moment. */
function useSimilar(pin: Pin): Pin[] | null {
  const mature = useStore(matureStore);
  const showAi = useStore(showAiStore);
  const [pins, setPins] = useState<Pin[] | null>(null);
  useEffect(() => {
    if (!canCompare(pin)) return;
    let live = true;
    let t = 0;
    const ask = (again: boolean) =>
      searchPage(`like:${pin.id}`, 1, mature, showAi).then(
        (r) => {
          if (!live) return;
          const found = r.pins.filter((p) => p.id !== pin.id).slice(0, 18);
          if (found.length) setPins(found);
          // the server was still looking: one more go
          if (again && (r.short || !found.length)) t = window.setTimeout(() => void ask(false), 2500);
          else if (!found.length) setPins([]);
        },
        () => live && setPins((p) => p ?? []),
      );
    t = window.setTimeout(() => void ask(true), 300);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [pin.id, mature, showAi]); // eslint-disable-line react-hooks/exhaustive-deps
  return pins;
}

function MiniTile({ pin, onShow }: { pin: Pin; onShow: (p: Pin) => void }) {
  const veiled = useVeiled(pin);
  return (
    <button className={`lb-mini${veiled ? ' veiled' : ''}`} style={{ background: pin.color }} onClick={() => onShow(pin)} aria-label={pin.title || 'Similar picture'}>
      <img src={pin.thumb} srcSet={pin.srcset} sizes="130px" alt="" loading="lazy" decoding="async" onError={(e) => e.currentTarget.parentElement?.remove()} />
    </button>
  );
}

/**
 * Everything about the picture on screen: swipe up on phones, "i" or a click on the
 * caption elsewhere. A sheet under the picture, or a column beside it on wide screens.
 */
export function Details({ pin, onLeave, onShow, onLess }: { pin: Pin; onLeave: () => void; onShow: (p: Pin) => void; onLess: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const similar = useSimilar(pin);
  useEffect(() => box.current?.scrollTo(0, 0), [pin.id]);
  return (
    <div className="lb-info" ref={box} role="region" aria-label="Details">
      <h2 dir="auto">{pin.title || 'Untitled'}</h2>
      <Facts pin={pin} />
      <Why pin={pin} onLess={onLess} />
      {!!pin.tags?.length && (
        <div className="lb-info-tags">
          {pin.tags.map((t) => (
            <a key={t} href={href.feed(t)} onClick={onLeave}>
              {t}
            </a>
          ))}
        </div>
      )}
      <Swatches pin={pin} />
      {canCompare(pin) && similar?.length !== 0 && (
        <>
          <div className="lb-info-head">
            <span>More like this</span>
            <a href={href.feed(`like:${pin.id}`)} onClick={() => (signals.note(pin, 'similar'), onLeave())}>
              See all <ArrowRight size={14} />
            </a>
          </div>
          <div className="lb-minis" aria-busy={!similar}>
            {similar ? similar.map((p) => <MiniTile key={p.id} pin={p} onShow={onShow} />) : Array.from({ length: 6 }, (_, i) => <span key={i} className="lb-mini wait" />)}
          </div>
        </>
      )}
    </div>
  );
}
