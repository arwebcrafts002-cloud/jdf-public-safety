-- Security review 24 Nov 2026: strip class addresses and private links already saved in the email log.
-- api/_lib/email.js logSend does this for new rows. Safe to run again.
update email_sends set html = null,
  data = case when data is null then null else data
    || case when data ? 'session_location' then jsonb_build_object('session_location','[withheld]') else '{}'::jsonb end
    || case when data ? 'arrival_notes'    then jsonb_build_object('arrival_notes','[withheld]')    else '{}'::jsonb end end
where template like 'training%';
update email_sends set
  html = regexp_replace(html, '([?&](t|token|sig|s|k|key|code|id)=)[^"''&\s<>]{8,}', '\1[redacted]', 'g'),
  data = regexp_replace(data::text, '([?&](t|token|sig|s|k|key|code|id)=)[^"''&\s<>]{8,}', '\1[redacted]', 'g')::jsonb
where html ~ '[?&](t|token|sig|s|k|key|code|id)=' or data::text ~ '[?&](t|token|sig|s|k|key|code|id)=';
