import {createHmac} from 'node:crypto';
import {normalizePhone} from '../shared/phone.mjs';
import {ApiError} from './http.mjs';
export {normalizePhone};
export function phoneHash(value,secret,country='SN'){
 let phone;try{phone=normalizePhone(value,country);}catch{throw new ApiError(400,'invalid_phone','Vérifiez le numéro de téléphone et son indicatif.');}
 if(!phone)return null;
 if(typeof secret!=='string'||secret.length<32)throw new ApiError(503,'phone_configuration_required','Le service attend sa configuration confidentielle.');
 return createHmac('sha256',secret).update('alicia-jeff:guest-phone:v1:'+phone).digest('hex');
}
