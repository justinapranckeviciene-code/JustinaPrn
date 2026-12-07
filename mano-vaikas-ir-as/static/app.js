const form=document.querySelector('#form');
if(form){
 for(const field of form.querySelectorAll('fieldset')){
 const prefix=field.dataset.person+'_';
 const get=n=>field.querySelector('[name="'+prefix+n+'"]');
 const sync=()=>{get('time').disabled=get('unknown').checked;get('time').required=!get('unknown').checked;get('time').setCustomValidity('');if(get('unknown').checked)get('time').value=''};
 get('unknown').addEventListener('change',sync);sync();
 for(const [name,max,parts,separator] of [['date',8,[4,2,2],'-'],['time',4,[2,2],':']]){
 const el=get(name);el.addEventListener('input',()=>{let digits=el.value.replace(/\D/g,'').slice(0,max),chunks=[];for(const size of parts){if(!digits)break;chunks.push(digits.slice(0,size));digits=digits.slice(size)}const value=chunks.join(separator);if(el.value!==value)el.value=value;el.setCustomValidity('')});
 }
 for(const n of ['city','country'])get(n).addEventListener('input',()=>{const sel=get('place_id');sel.replaceChildren(new Option('Pasirink miestą',''));sel.required=false;sel.closest('label').hidden=true});
 }
 const error=document.querySelector('#form-error');if(error)error.scrollIntoView({block:'center'});
}
