import { L } from '../pilot';
import React from 'react';
import { useTranslation } from 'react-i18next';
import { Phone, Navigation } from 'lucide-react';
import { guardedTelDial } from '../utils/demoMode';

const CAPABILITY_STYLE = {
  can_treat: { color: '#15803D', key: 'card.can_treat', text: 'Can treat serious injury' },
  cannot_treat: { color: '#B91C1C', key: 'card.cannot_treat', text: 'Cannot treat serious injury' },
  unknown: { color: '#64748B', key: 'card.capability_unknown', text: 'Treatment ability not confirmed' },
};

// Doctor-checked capability from data/hospital_capability.json, with the
// date it was last confirmed so users can judge how fresh it is.
function CapabilityBadge({ capability, t }) {
  const style = CAPABILITY_STYLE[capability.status] || CAPABILITY_STYLE.unknown;
  return (
    <div className="cc-capability" style={{ color: style.color, fontSize: 12, fontWeight: 700, marginTop: 4 }}>
      {t(style.key, style.text)}
      {capability.verifiedOn && (
        <span style={{ fontWeight: 400, opacity: 0.8 }}>
          {' · '}{t('card.checked_on', 'checked')} {capability.verifiedOn}
        </span>
      )}
    </div>
  );
}

export default function ContactCard({ contact, directorySource }) {
  const { t } = useTranslation();
  const { name, category, distance, phone, isOpen, aiReason, lat, lon, capability } = contact;

  const phoneClean = phone ? phone.replace(/\s+/g, '') : null;
  const callHref   = phoneClean ? `tel:${phoneClean}` : null;

  const mapsHref = (typeof lat === 'number' && typeof lon === 'number')
    ? `https://www.google.com/maps/dir/?api=1&destination=${lat},${lon}`
    : null;

  const cat = (category || 'repair').toLowerCase();

  const kmValue = typeof distance === 'number' ? distance.toFixed(1) : '—';
  return (
    <article className="rs-entry">
      <div className="rs-entry-body">
        <div className="rs-entry-name">{name}</div>
        <div className="rs-entry-meta">
          <strong>{kmValue} {t('card.km', 'km')}</strong>
          <span>{t(`category.${cat === 'tyre' ? 'puncture' : cat}`, cat)}</span>
          <span className={isOpen === false ? 'rs-shut' : ''}>
            {t(isOpen === true ? 'card.open' : isOpen === false ? 'card.closed' : 'card.unknown_status')}
          </span>
        </div>
        {capability && <CapabilityBadge capability={capability} t={t}/>}
        {cat === 'hospital' && <details className="pilot-info">
          <summary>{L("Hospital details")}</summary>
          {/^(jonai (community health centre|chc)|dhemaji civil hospital|silapathar model hospital)$/i.test(name.trim()) &&
            <a href="https://dhemaji.assam.gov.in/as/node/931" target="_blank" rel="noopener noreferrer">Dhemaji · Assam Health &amp; Family Welfare ↗</a>}
          <p>{L(directorySource || "Nearby search")} · {contact.source || L("Source unknown")}</p>
          <p>{phoneClean ? (contact.phone_verified === true && contact.phone_verified_on ? L("Verified")+ " · "+contact.phone_verified_on : L("Phone unverified")) : t("actions.no_phone")}</p>
          <p>{L("Emergency department unconfirmed")}</p>
          {!capability && <p>{t("card.capability_unknown", "Treatment ability not confirmed")}</p>}
          <p>{Number.isFinite(contact.duration_s) ? Math.ceil(contact.duration_s/60)+" min" : L("Tap a map marker for driving time")}</p>
        </details>}
        {aiReason && <div className="cc-reason">{aiReason}</div>}
        {callHref ? (
          <a className="rs-entry-tel" href={callHref} id={'call-btn-' + phoneClean}
            onClick={e => guardedTelDial(e, phoneClean, name)}><Phone size={15}/>{phone}</a>
        ) : <div className="rs-entry-missing">{t('actions.no_phone')}</div>}
      </div>
      {mapsHref && <a className="rs-entry-dir" href={mapsHref} target="_blank" rel="noopener noreferrer"
        aria-label={'Open directions to ' + name + ' in Google Maps'}>
        <Navigation size={17}/>{t('actions.directions')}
      </a>}
    </article>
  );
}
