/**
 * Decoding tables for codes GDELT itself uses (not project categories): FIPS 10-4 country codes
 * and the 20 CAMEO event root codes.
 */

const FIPS = `AF Afghanistan|AL Albania|AG Algeria|AQ American Samoa|AN Andorra|AO Angola|AV Anguilla|AY Antarctica|AC Antigua and Barbuda|AR Argentina|AM Armenia|AA Aruba|AS Australia|AU Austria|AJ Azerbaijan|BF Bahamas|BA Bahrain|BG Bangladesh|BB Barbados|BO Belarus|BE Belgium|BH Belize|BN Benin|BD Bermuda|BT Bhutan|BL Bolivia|BK Bosnia and Herzegovina|BC Botswana|BR Brazil|IO British Indian Ocean Territory|VI British Virgin Islands|BX Brunei|BU Bulgaria|UV Burkina Faso|BM Myanmar|BY Burundi|CB Cambodia|CM Cameroon|CA Canada|CV Cape Verde|CJ Cayman Islands|CT Central African Republic|CD Chad|CI Chile|CH China|CO Colombia|CN Comoros|CF Congo|CG DR Congo|CW Cook Islands|CS Costa Rica|IV Ivory Coast|HR Croatia|CU Cuba|UC Curacao|CY Cyprus|EZ Czechia|DA Denmark|DJ Djibouti|DO Dominica|DR Dominican Republic|EC Ecuador|EG Egypt|ES El Salvador|EK Equatorial Guinea|ER Eritrea|EN Estonia|ET Ethiopia|FK Falkland Islands|FO Faroe Islands|FJ Fiji|FI Finland|FR France|FG French Guiana|FP French Polynesia|GB Gabon|GA Gambia|GZ Gaza Strip|GG Georgia|GM Germany|GH Ghana|GI Gibraltar|GR Greece|GL Greenland|GJ Grenada|GP Guadeloupe|GQ Guam|GT Guatemala|GK Guernsey|GV Guinea|PU Guinea-Bissau|GY Guyana|HA Haiti|VT Vatican City|HO Honduras|HK Hong Kong|HU Hungary|IC Iceland|IN India|ID Indonesia|IR Iran|IZ Iraq|EI Ireland|IM Isle of Man|IS Israel|IT Italy|JM Jamaica|JA Japan|JE Jersey|JO Jordan|KZ Kazakhstan|KE Kenya|KR Kiribati|KN North Korea|KS South Korea|KV Kosovo|KU Kuwait|KG Kyrgyzstan|LA Laos|LG Latvia|LE Lebanon|LT Lesotho|LI Liberia|LY Libya|LS Liechtenstein|LH Lithuania|LU Luxembourg|MC Macau|MK North Macedonia|MA Madagascar|MI Malawi|MY Malaysia|MV Maldives|ML Mali|MT Malta|RM Marshall Islands|MB Martinique|MR Mauritania|MP Mauritius|MF Mayotte|MX Mexico|FM Micronesia|MD Moldova|MN Monaco|MG Mongolia|MJ Montenegro|MH Montserrat|MO Morocco|MZ Mozambique|WA Namibia|NR Nauru|NP Nepal|NL Netherlands|NC New Caledonia|NZ New Zealand|NU Nicaragua|NG Niger|NI Nigeria|NE Niue|CQ Northern Mariana Islands|NO Norway|MU Oman|PK Pakistan|PS Palau|PM Panama|PP Papua New Guinea|PA Paraguay|PE Peru|RP Philippines|PL Poland|PO Portugal|RQ Puerto Rico|QA Qatar|RE Reunion|RO Romania|RS Russia|RW Rwanda|SH Saint Helena|SC Saint Kitts and Nevis|ST Saint Lucia|VC Saint Vincent and the Grenadines|WS Samoa|SM San Marino|TP Sao Tome and Principe|SA Saudi Arabia|SG Senegal|RI Serbia|SE Seychelles|SL Sierra Leone|SN Singapore|NN Sint Maarten|LO Slovakia|SI Slovenia|BP Solomon Islands|SO Somalia|SF South Africa|OD South Sudan|SP Spain|CE Sri Lanka|SU Sudan|NS Suriname|SV Svalbard|WZ Eswatini|SW Sweden|SZ Switzerland|SY Syria|TW Taiwan|TI Tajikistan|TZ Tanzania|TH Thailand|TT Timor-Leste|TO Togo|TN Tonga|TD Trinidad and Tobago|TS Tunisia|TU Turkey|TX Turkmenistan|TK Turks and Caicos Islands|TV Tuvalu|UG Uganda|UP Ukraine|AE United Arab Emirates|TC United Arab Emirates|UK United Kingdom|US United States|UY Uruguay|UZ Uzbekistan|NH Vanuatu|VE Venezuela|VM Vietnam|VQ US Virgin Islands|WF Wallis and Futuna|WE West Bank|WI Western Sahara|YM Yemen|ZA Zambia|ZI Zimbabwe|OS Open seas (undersea features)`;

const FIPS_MAP = new Map<string, string>(
  FIPS.split('|').map((s) => [s.slice(0, 2), s.slice(3)]),
);

/** Country name for a GDELT FIPS code; the code itself when unknown. */
export const countryName = (fips: string): string =>
  FIPS_MAP.get(fips.toUpperCase()) ?? fips;

/** CAMEO event root codes (the top level of GDELT's event taxonomy). */
export const CAMEO_ROOT: Record<string, string> = {
  '01': 'Public statement',
  '02': 'Appeal',
  '03': 'Intent to cooperate',
  '04': 'Consult',
  '05': 'Diplomatic cooperation',
  '06': 'Material cooperation',
  '07': 'Provide aid',
  '08': 'Yield',
  '09': 'Investigate',
  '10': 'Demand',
  '11': 'Disapprove',
  '12': 'Reject',
  '13': 'Threaten',
  '14': 'Protest',
  '15': 'Show of force',
  '16': 'Reduce relations',
  '17': 'Coerce',
  '18': 'Assault',
  '19': 'Fight',
  '20': 'Mass violence',
};
export const cameoName = (code: string) => CAMEO_ROOT[code] ?? `CAMEO ${code}`;

/** snake_case or UPPER_SNAKE code to a readable label. */
export function humanize(code: string): string {
  const s = code.replace(/_/g, ' ').toLowerCase();
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** GKG theme code to a readable label: "WB_167_PORTS" -> "Ports", "CRISISLEX_C07_SAFETY" -> "Safety". */
export function humanizeTheme(code: string): string {
  const stripped = code.replace(
    /^(WB_\d+_|TAX_FNCACT_|TAX_ETHNICITY_|TAX_|EPU_CATS_|EPU_|UNGP_|USPEC_|CRISISLEX_C\d+_|CRISISLEX_)/,
    '',
  );
  return humanize(stripped || code);
}

/** Two-letter ccTLD of a publisher domain as an ISO region, or null (.com, .org, ...). */
export function publisherRegion(source: string): string | null {
  const host = source.trim().toLowerCase().replace(/^[a-z]+:\/\//, '').split(/[/?#:]/)[0];
  const tld = host.split('.').pop() ?? '';
  if (tld.length !== 2) return null;
  const iso = tld === 'uk' ? 'GB' : tld.toUpperCase();
  try {
    const name = new Intl.DisplayNames(['en'], { type: 'region' }).of(iso);
    return name && name !== iso ? name : null;
  } catch {
    return null;
  }
}
