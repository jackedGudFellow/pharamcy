// Public keys that may sign trial and licence links (see js/licence.js and
// make-trial.html). Only the public half is here; the private half stays with
// whoever issues links. To change keys, add the new one, issue links with it,
// and remove the old one once its links have run out.
export const LICENCE_KEYS = [
  { kid: 'k1-mxk8kc8h', kty: 'EC', crv: 'P-256', x: 'wf8Cpd9-LYmUVmoh6mSMlv5GJYV_4bgriaCEgzzu6Jc', y: 'S5a_Q_4OFbHmat5sjnDoKP0Hw3cr3YmJPWF8o6OPzFw' },
];

// A new browser needs a trial or licence link to open the till. Browsers that
// already had the app before links existed keep working without one.
export const LICENCE_REQUIRED = true;
