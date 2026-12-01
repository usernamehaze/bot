/* (v372) the hackathon demo: every Plus feature free and no prices shown, until the end of 23 December 2026,
   Philippine time. After that the page shows its prices again by itself. (A file of its own: the site's
   security policy runs no script written inside the page.) */
if (Date.now() < Date.parse('2026-12-24T00:00:00+08:00') && !window.CASSIE_NO_DEMO) document.documentElement.classList.add('demo-free');
