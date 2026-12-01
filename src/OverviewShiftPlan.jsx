import { useEffect, useState } from 'react';
import { api } from './api.js';
import ShiftRotation from './ShiftRotation.jsx';
import PhoneReminders from './PhoneReminders.jsx';
import './executive.css';

// Overview card for executives: this line's division shift rotation, with the weekly confirm prompt.
// Edits are optimistic (ShiftRotation shows them at once and puts the old plan back if the save fails).
export default function OverviewShiftPlan({ line }) {
  const [plan, setPlan] = useState(null);
  useEffect(() => {
    let live = true; setPlan(null);
    const load = () => api('/shift-plan').then(result => { if (live) setPlan(result); }, () => {});
    load();
    // Another executive may change it: reload when the tab comes back into view.
    const visible = () => { if (document.visibilityState === 'visible') load(); };
    document.addEventListener('visibilitychange', visible);
    return () => { live = false; document.removeEventListener('visibilitychange', visible); };
  }, [line]);
  if (!plan?.groupId) return null;
  return <><ShiftRotation key={plan.groupId} groupId={plan.groupId} rotation={plan.rotation} canEdit={!!plan.canEdit} weekly title="Shift rotation" group={plan.group}/><PhoneReminders/></>;
}
