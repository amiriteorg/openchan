import { useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { shotThumb, type AppCard, type Shot } from './api';
import { proxyPath } from '../../src/lib/gridImage';
import { href } from './state';
import { ScrollRow } from './ui';

/** The shape a store's screens usually have, until the picture itself says. */
export const usualRatio = (platform: AppCard['platform'], s: Shot) => (s.w && s.h ? s.w / s.h : platform === 'mac' ? 1.6 : platform === 'web' ? 4 / 3 : platform === 'desktop' ? 1.6 : s.pad ? 0.75 : 0.4614);

export function ShotImg({ s, platform, alt = '', onRatio }: { s: Shot; platform: AppCard['platform']; alt?: string; onRatio?: (r: number) => void }) {
  const [ratio, setRatio] = useState(() => usualRatio(platform, s));
  const [bad, setBad] = useState(false);
  if (bad) return null;
  return (
    <img
      className="shot"
      src={shotThumb(s)}
      alt={alt}
      loading="lazy"
      decoding="async"
      style={{ aspectRatio: String(ratio) }}
      onLoad={(e) => {
        const r = e.currentTarget.naturalWidth / e.currentTarget.naturalHeight;
        if (r && Math.abs(r - ratio) > 0.01) setRatio(r);
        if (r) onRatio?.(r);
      }}
      onError={() => setBad(true)}
    />
  );
}

export const AppIcon = ({ a, size = 40 }: { a: Pick<AppCard, 'icon' | 'name'>; size?: number }) =>
  a.icon ? <img className="app-icon" src={proxyPath(a.icon, 160)} width={size} height={size} alt="" loading="lazy" decoding="async" /> : <span className="app-icon none" style={{ width: size, height: size }} aria-hidden="true">{a.name[0]}</span>;

export function AppTile({ a }: { a: AppCard }) {
  return (
    <a className={`app-card p-${a.platform}`} href={href.app(a.id)}>
      <span className="app-shots">
        {a.shots.slice(0, a.platform === 'ios' && !a.shots[0]?.pad ? 3 : 1).map((s, i) => (
          <ShotImg key={i} s={s} platform={a.platform} />
        ))}
      </span>
      <span className="app-line">
        <AppIcon a={a} size={34} />
        <span className="app-name">
          <strong className="ellipsis">{a.name}</strong>
          <span className="dim ellipsis">
            {a.genre} · {a.screens} {a.screens === 1 ? 'screen' : 'screens'}
          </span>
        </span>
      </span>
    </a>
  );
}

/** Above the results of a search about interfaces, or for an app by its name. */
export function AppStrip({ apps, q }: { apps: AppCard[]; q: string }) {
  return (
    <section className="app-strip" aria-label="App screens">
      <ScrollRow className="scroll app-row" label="Apps">
        {apps.map((a) => (
          <a key={a.id} className="app-mini" href={href.app(a.id)}>
            <span className="app-mini-shots">{a.shots.slice(0, a.platform === 'ios' ? 2 : 1).map((s, i) => <ShotImg key={i} s={s} platform={a.platform} />)}</span>
            <span className="ellipsis">{a.name.split(/[:–—]| - /)[0]}</span>
          </a>
        ))}
        <a className="app-mini more" href={href.apps({ q })}>
          All apps <ChevronRight size={16} />
        </a>
      </ScrollRow>
    </section>
  );
}
