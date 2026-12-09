'use strict';
/**
 * Country -> approximate centre, for EVERY sovereign country (195).
 *
 * `cities.js` only ever listed the ~85 countries the app had seen a bottle
 * from. A bottle aimed at any other country had no point to aim at, so
 * makeVoyage() fell back to a random mid-ocean coordinate with no name —
 * the map then showed a bottle "thrown from" nowhere. This table closes
 * that gap: one entry per UN member state (plus Palestine and the Holy See).
 *
 * The values are country centres (mledoze/countries data), NOT coastlines:
 * makeVoyage() snaps both ends to real water with the land mask, so an
 * inland centre is correct input — it is a direction, not a harbour.
 *
 * Keys are already normalised exactly the way cities.countryCentroid()
 * normalises a lookup: lower-case, accents removed, letters and spaces only.
 */
module.exports = [
  ['afghanistan', 33, 65], ['albania', 41, 20], ['algeria', 28, 3],
  ['andorra', 42.5, 1.5], ['angola', -12.5, 18.5], ['antigua and barbuda', 17.05, -61.8],
  ['argentina', -34, -64], ['armenia', 40, 45], ['australia', -27, 133],
  ['austria', 47.33, 13.33], ['azerbaijan', 40.5, 47.5], ['bahamas', 24.25, -76],
  ['the bahamas', 24.25, -76], ['bahrain', 26, 50.55], ['bangladesh', 24, 90],
  ['barbados', 13.17, -59.53], ['belarus', 53, 28], ['belgium', 50.83, 4],
  ['belize', 17.25, -88.75], ['benin', 9.5, 2.25], ['bhutan', 27.5, 90.5],
  ['bolivia', -17, -65], ['bosnia and herzegovina', 44, 18], ['botswana', -22, 24],
  ['brazil', -10, -55], ['brunei', 4.5, 114.67], ['bulgaria', 43, 25],
  ['burkina faso', 13, -2], ['burundi', -3.5, 30], ['cambodia', 13, 105],
  ['cameroon', 6, 12], ['canada', 60, -95], ['cape verde', 16, -24],
  ['cabo verde', 16, -24], ['central african republic', 7, 21], ['chad', 15, 19],
  ['chile', -30, -71], ['china', 35, 105], ['colombia', 4, -72],
  ['comoros', -12.17, 44.25], ['congo', -1, 15], ['republic of the congo', -1, 15],
  ['congo brazzaville', -1, 15], ['costa rica', 10, -84], ['croatia', 45.17, 15.5],
  ['cuba', 21.5, -80], ['cyprus', 35, 33], ['czechia', 49.75, 15.5],
  ['czech republic', 49.75, 15.5], ['dr congo', 0, 25], ['democratic republic of the congo', 0, 25],
  ['congo kinshasa', 0, 25], ['denmark', 56, 10], ['djibouti', 11.5, 43],
  ['dominica', 15.42, -61.33], ['dominican republic', 19, -70.67], ['ecuador', -2, -77.5],
  ['egypt', 27, 30], ['el salvador', 13.83, -88.92], ['equatorial guinea', 2, 10],
  ['eritrea', 15, 39], ['estonia', 59, 26], ['eswatini', -26.5, 31.5],
  ['ethiopia', 8, 38], ['fiji', -18, 175], ['finland', 64, 26],
  ['france', 46, 2], ['gabon', -1, 11.75], ['gambia', 13.47, -16.57],
  ['the gambia', 13.47, -16.57], ['georgia', 42, 43.5], ['germany', 51, 9],
  ['ghana', 8, -2], ['greece', 39, 22], ['grenada', 12.12, -61.67],
  ['guatemala', 15.5, -90.25], ['guinea', 11, -10], ['guinea bissau', 12, -15],
  ['guyana', 5, -59], ['haiti', 19, -72.42], ['honduras', 15, -86.5],
  ['hungary', 47, 20], ['iceland', 65, -18], ['india', 20, 77],
  ['indonesia', -5, 120], ['iran', 32, 53], ['iraq', 33, 44],
  ['ireland', 53, -8], ['israel', 31.47, 35.13], ['italy', 42.83, 12.83],
  ['ivory coast', 8, -5], ['cote divoire', 8, -5], ['jamaica', 18.25, -77.5],
  ['japan', 36, 138], ['jordan', 31, 36], ['kazakhstan', 48, 68],
  ['kenya', 1, 38], ['kiribati', 1.42, 173], ['kuwait', 29.5, 45.75],
  ['kyrgyzstan', 41, 75], ['laos', 18, 105], ['latvia', 57, 25],
  ['lebanon', 33.83, 35.83], ['lesotho', -29.5, 28.5], ['liberia', 6.5, -9.5],
  ['libya', 25, 17], ['liechtenstein', 47.27, 9.53], ['lithuania', 56, 24],
  ['luxembourg', 49.75, 6.17], ['madagascar', -20, 47], ['malawi', -13.5, 34],
  ['malaysia', 2.5, 112.5], ['maldives', 3.25, 73], ['mali', 17, -4],
  ['malta', 35.83, 14.58], ['marshall islands', 9, 168], ['mauritania', 20, -12],
  ['mauritius', -20.28, 57.55], ['mexico', 23, -102], ['micronesia', 6.92, 158.25],
  ['federated states of micronesia', 6.92, 158.25], ['moldova', 47, 29], ['monaco', 43.73, 7.4],
  ['mongolia', 46, 105], ['montenegro', 42.5, 19.3], ['morocco', 32, -5],
  ['mozambique', -18.25, 35], ['myanmar', 22, 98], ['namibia', -22, 17],
  ['nauru', -0.53, 166.92], ['nepal', 28, 84], ['netherlands', 52.5, 5.75],
  ['new zealand', -41, 174], ['nicaragua', 13, -85], ['niger', 16, 8],
  ['nigeria', 10, 8], ['north korea', 40, 127], ['north macedonia', 41.83, 22],
  ['norway', 62, 10], ['oman', 21, 57], ['pakistan', 30, 70],
  ['palau', 7.5, 134.5], ['palestine', 31.9, 35.2], ['state of palestine', 31.9, 35.2],
  ['panama', 9, -80], ['papua new guinea', -6, 147], ['paraguay', -23, -58],
  ['peru', -10, -76], ['philippines', 13, 122], ['poland', 52, 20],
  ['portugal', 39.5, -8], ['qatar', 25.5, 51.25], ['romania', 46, 25],
  ['russia', 60, 100], ['rwanda', -2, 30], ['saint kitts and nevis', 17.33, -62.75],
  ['saint lucia', 13.88, -60.97], ['saint vincent and the grenadines', 13.25, -61.2], ['samoa', -13.58, -172.33],
  ['san marino', 43.77, 12.42], ['saudi arabia', 25, 45], ['senegal', 14, -14],
  ['serbia', 44, 21], ['seychelles', -4.58, 55.67], ['sierra leone', 8.5, -11.5],
  ['singapore', 1.37, 103.8], ['slovakia', 48.67, 19.5], ['slovenia', 46.12, 14.82],
  ['solomon islands', -8, 159], ['somalia', 10, 49], ['south africa', -29, 24],
  ['south korea', 37, 127.5], ['south sudan', 7, 30], ['spain', 40, -4],
  ['sri lanka', 7, 81], ['sudan', 15, 30], ['suriname', 4, -56],
  ['sweden', 62, 15], ['switzerland', 47, 8], ['syria', 35, 38],
  ['sao tome and principe', 1, 7], ['tajikistan', 39, 71], ['tanzania', -6, 35],
  ['thailand', 15, 100], ['timor leste', -8.83, 125.92], ['east timor', -8.83, 125.92],
  ['togo', 8, 1.17], ['tonga', -20, -175], ['trinidad and tobago', 11, -61],
  ['tunisia', 34, 9], ['turkmenistan', 40, 60], ['tuvalu', -8, 178],
  ['turkey', 39, 35], ['turkiye', 39, 35], ['uganda', 1, 32],
  ['ukraine', 49, 32], ['united arab emirates', 24, 54], ['united kingdom', 54, -2],
  ['united states', 38, -97], ['usa', 38, -97], ['united states of america', 38, -97],
  ['uruguay', -33, -56], ['uzbekistan', 41, 64], ['vanuatu', -16, 167],
  ['vatican city', 41.9, 12.45], ['holy see', 41.9, 12.45], ['vatican', 41.9, 12.45],
  ['venezuela', 8, -66], ['vietnam', 16.17, 107.83], ['yemen', 15, 48],
  ['zambia', -15, 30], ['zimbabwe', -20, 30],
];
