/** Country names and common short forms, for the location-strength stage: a title or place
 * that only names a country is not specific evidence. Compared after `normName`. */
const COUNTRIES = `
Afghanistan, Albania, Algeria, Andorra, Angola, Antigua and Barbuda, Argentina, Armenia, Australia, Austria,
Azerbaijan, Bahamas, Bahrain, Bangladesh, Barbados, Belarus, Belgium, Belize, Benin, Bhutan, Bolivia,
Bosnia and Herzegovina, Bosnia, Botswana, Brazil, Brunei, Bulgaria, Burkina Faso, Burundi, Cabo Verde,
Cape Verde, Cambodia, Cameroon, Canada, Central African Republic, Chad, Chile, China, Colombia, Comoros,
Congo, Democratic Republic of the Congo, DR Congo, DRC, Republic of the Congo, Costa Rica, Cote d'Ivoire,
Ivory Coast, Croatia, Cuba, Cyprus, Czechia, Czech Republic, Denmark, Djibouti, Dominica,
Dominican Republic, Ecuador, Egypt, El Salvador, Equatorial Guinea, Eritrea, Estonia, Eswatini, Swaziland,
Ethiopia, Fiji, Finland, France, Gabon, Gambia, Georgia, Germany, Ghana, Greece, Grenada, Guatemala, Guinea,
Guinea-Bissau, Guyana, Haiti, Honduras, Hungary, Iceland, India, Indonesia, Iran, Iraq, Ireland, Israel,
Italy, Jamaica, Japan, Jordan, Kazakhstan, Kenya, Kiribati, Kosovo, Kuwait, Kyrgyzstan, Laos, Latvia,
Lebanon, Lesotho, Liberia, Libya, Liechtenstein, Lithuania, Luxembourg, Madagascar, Malawi, Malaysia,
Maldives, Mali, Malta, Marshall Islands, Mauritania, Mauritius, Mexico, Micronesia, Moldova, Monaco,
Mongolia, Montenegro, Morocco, Mozambique, Myanmar, Burma, Namibia, Nauru, Nepal, Netherlands, Holland,
New Zealand, Nicaragua, Niger, Nigeria, North Korea, North Macedonia, Macedonia, Norway, Oman, Pakistan,
Palau, Palestine, Panama, Papua New Guinea, Paraguay, Peru, Philippines, Poland, Portugal, Qatar, Romania,
Russia, Rwanda, Saint Kitts and Nevis, Saint Lucia, Saint Vincent and the Grenadines, Samoa, San Marino,
Sao Tome and Principe, Saudi Arabia, Saudi, Senegal, Serbia, Seychelles, Sierra Leone, Singapore, Slovakia,
Slovenia, Solomon Islands, Somalia, South Africa, South Korea, South Sudan, Spain, Sri Lanka, Sudan,
Suriname, Sweden, Switzerland, Syria, Taiwan, Tajikistan, Tanzania, Thailand, Timor-Leste, East Timor, Togo,
Tonga, Trinidad and Tobago, Tunisia, Turkey, Turkiye, Turkmenistan, Tuvalu, Uganda, Ukraine,
United Arab Emirates, UAE, United Kingdom, UK, Britain, Great Britain, England, United States,
United States of America, US, USA, America, Uruguay, Uzbekistan, Vanuatu, Vatican, Venezuela, Vietnam,
Yemen, Zambia, Zimbabwe, Hong Kong, Macau, Puerto Rico
`;

/** Lowercase, no dots or accents of the common kind, hyphens and runs of spaces collapsed, no leading "the". */
export const normName = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/\./g, '')
    .replace(/[\s-]+/g, ' ')
    .trim()
    .replace(/^the /, '');

export const COUNTRY_NAMES: ReadonlySet<string> = new Set(
  COUNTRIES.split(',').map(normName).filter(Boolean),
);
