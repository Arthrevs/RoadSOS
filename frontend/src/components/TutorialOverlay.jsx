import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Activity, ArrowRight, ArrowLeft, Car, ChevronRight, CircleHelp, Copy, DownloadCloud,
  HeartPulse, Hospital, IdCard, MapPin, Menu, Navigation, Phone, Route,
  RotateCw, Send, ShieldCheck, Users, Zap,
} from 'lucide-react';
import { SEARCH_DISTANCE_M, SEARCH_INTERVAL_MS } from '../hooks/useServiceSearch';
import './TutorialOverlay.css';

const tours = {
  quick: ['home', 'share', 'priority', 'alerts'],
  full: ['home', 'medical', 'nearby', 'share', 'priority', 'response', 'offline', 'trip', 'alerts'],
};

// Illustrations only. A tutorial must never start an alert, dial or change a setting.
const pages = {
  home: [Menu, 'RoadSOS', [[Menu, 'sidebar.menu'], [IdCard, 'actions.medical_id'], [Activity, 'Trip log']]],
  medical: [IdCard, 'actions.medical_id', [[HeartPulse, 'tutorial.full.lines_2_1_1'], [Users, 'dispatch.your_circle']]],
  nearby: [MapPin, 'header.nearby_services', [[RotateCw, 'actions.refresh_location'], [MapPin, 'sidebar.manual_location'], [Navigation, 'actions.directions']]],
  share: [Send, 'tutorial.quick.title_2', [[Send, 'sos.send'], [Copy, 'sos.copy_coords'], [Phone, 'dispatch.role_emergency']]],
  priority: [CircleHelp, 'actions.prioritise', [[HeartPulse, 'triage.injured_q'], [Car, 'triage.blocking_q'], [RotateCw, 'actions.re_prioritise']]],
  response: [Users, 'dispatch.your_circle', [[Phone, 'dispatch.role_emergency'], [Hospital, 'dispatch.role_hospital'], [Navigation, 'actions.directions']]],
  offline: [DownloadCloud, 'sidebar.plan_trip', [[Menu, 'sidebar.menu'], [DownloadCloud, 'sidebar.save_area'], [Route, 'sidebar.plan_trip']]],
  trip: [Activity, 'Trip log', [[Car, 'Start logging'], [Activity, 'Resume logging'], [DownloadCloud, 'Export']]],
  alerts: [ShieldCheck, 'Trip log · SMS', [[ShieldCheck, 'Send real SMS alerts'], [HeartPulse, 'I’m OK'], [Menu, 'sidebar.open_crash_test']]],
};

export default function TutorialOverlay({ onComplete, emergencyNumber }) {
  const { t } = useTranslation();
  const [mode, setMode] = useState(null);
  const [index, setIndex] = useState(0);
  const dialog = useRef(null);
  const heading = useRef(null);
  const steps = tours[mode];
  const page = steps?.[index];
  const [Icon, title, rows] = pages[page] || [Route, 'sidebar.tutorial'];
  const last = index === steps?.length - 1;
  const label = key => key.includes('.') ? t(key) : key;

  useEffect(() => {
    const el = dialog.current;
    el.showModal();
    return () => el.close();
  }, []);

  useEffect(() => {
    heading.current.focus({ preventScroll: true });
    heading.current.parentElement.scrollTop = 0;
  }, [page]);

  return (
    <dialog ref={dialog} className="rs-tour" aria-labelledby="tour-title"
      onCancel={event => { event.preventDefault(); onComplete(); }}>
      <div className="rs-tour-frame">
        <header>
          <strong>{mode ? t('tutorial.' + mode + '_tour') : 'RoadSOS'}</strong>
          <button type="button" onClick={onComplete}>{t('tutorial.skip')}</button>
        </header>
        {mode && <div className="rs-tour-meter" aria-hidden="true">
          {steps.map((key, i) => <span key={key} className={i <= index ? 'filled' : ''} />)}
        </div>}
        <section key={page || 'start'}>
          <h2 ref={heading} id="tour-title" tabIndex={-1}>
            <span className="rs-tour-symbol"><Icon size={26} aria-hidden="true" /></span>
            {mode && <small>{t('tutorial.step_of', { current: index + 1, total: steps.length })}</small>}
            {label(title)}
          </h2>
          <p>{t('guide.' + (page || 'welcome'), {
            distance: SEARCH_DISTANCE_M, seconds: SEARCH_INTERVAL_MS / 1000,
          })}</p>
          {mode ? (
            <ul>
              {rows.map(([Glyph, key]) => (
                <li key={key} className={key === 'sos.send' ? 'rs-tour-sos' : ''}>
                  <Glyph size={19} aria-hidden="true" />{label(key)}{page === 'response' && Glyph === Phone && emergencyNumber && ` \u00b7 ${emergencyNumber}`}
                </li>
              ))}
            </ul>
          ) : Object.keys(tours).map(key => {
            const Glyph = key === 'quick' ? Zap : Route;
            return <button type="button" className="rs-tour-choice" key={key} onClick={() => setMode(key)}>
              <Glyph size={22} aria-hidden="true" />
              <span>{t('tutorial.' + key + '_tour')}<small>{t('guide.' + key)}</small></span>
              <ChevronRight size={18} aria-hidden="true" />
            </button>;
          })}
        </section>
        {mode && <footer>
          <button type="button" onClick={() => index ? setIndex(index - 1) : setMode(null)}>
            <ArrowLeft size={17} />{t('tutorial.back')}
          </button>
          <button type="button" className="rs-tour-next" onClick={() => last ? onComplete() : setIndex(index + 1)}>
            {t(last ? 'tutorial.done' : 'tutorial.next')}{!last && <ArrowRight size={17} />}
          </button>
        </footer>}
      </div>
    </dialog>
  );
}
