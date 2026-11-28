import parsePhoneNumber,{isSupportedCountry} from 'libphonenumber-js/max';
// The selected country applies only to national input. Explicit international
// prefixes always win. No inference from a suffix or another person's number.
export function normalizePhone(value,country='SN'){
 if(value===undefined||value===null||value==='')return null;
 if(typeof value!=='string'||value.length>60)throw Error('invalid_phone');
 let input=value.normalize('NFKC').trim();if(!input)return null;
 if(!/^[+0-9\s().-]+$/.test(input))throw Error('invalid_phone');
 if(input.startsWith('00'))input='+'+input.slice(2);
 if(typeof country!=='string'||(country!=='INTL'&&!isSupportedCountry(country)))throw Error('invalid_country');
 if(country==='INTL'&&!input.startsWith('+'))throw Error('international_prefix_required');
 const phone=parsePhoneNumber(input,{...(country==='INTL'?{}:{defaultCountry:country}),extract:false});
 if(!phone||phone.ext||!phone.isValid())throw Error('invalid_phone');return phone.number;
}
