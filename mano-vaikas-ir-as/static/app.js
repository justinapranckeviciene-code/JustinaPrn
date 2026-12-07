const form=document.querySelector('#form'),status=document.querySelector('#status');
async function json(url,options){const r=await fetch(url,options);const b=await r.json();if(!r.ok){const e=new Error(b.error||'Nepavyko atlikti veiksmo.');e.body=b;throw e}return b}
for(const field of form.querySelectorAll('fieldset')){
 const get=n=>field.querySelector('[name="'+n+'"]');
 get('unknown').addEventListener('change',()=>{get('time').disabled=get('unknown').checked;get('time').required=!get('unknown').checked;get('time').setCustomValidity('');if(get('unknown').checked)get('time').value=''});
 get('date').addEventListener('input',e=>{const el=e.target;const original=el.value;const digits=original.replace(/\D/g,'').slice(0,8);const formatted=digits.slice(0,4)+(digits.length>4?'-'+digits.slice(4,6):'')+(digits.length>6?'-'+digits.slice(6):'');if(original!==formatted)el.value=formatted;el.setCustomValidity('')});
 get('time').addEventListener('input',e=>{const el=e.target;const original=el.value;const digits=original.replace(/\D/g,'').slice(0,4);const formatted=digits.slice(0,2)+(digits.length>2?':'+digits.slice(2):'');if(original!==formatted)el.value=formatted;el.setCustomValidity('')});
 for(const n of ['city','country'])get(n).addEventListener('input',()=>{get('place_id').replaceChildren(new Option('Pasirink miestą',''));get('place_id').required=false;get('place_id').closest('label').hidden=true;});
}
form.addEventListener('submit',async e=>{
 e.preventDefault();const button=e.submitter||form.querySelector('button[type=submit]');const isSample=button.id==='sample-button';button.disabled=true;status.textContent='Skaičiuojama jūsų ryšio įžvalga…';
 try{
 let data={};for(const f of form.querySelectorAll('fieldset')){
 const g=n=>f.querySelector('[name="'+n+'"]')?.value||'';
 if(!/^\d{4}-\d{2}-\d{2}$/.test(g('date'))){const el=f.querySelector('[name=date]');el.setCustomValidity('Įrašyk visą datą, pvz. 1988-02-15.');el.reportValidity();throw Error('Patikrink gimimo datą.')}
 if(!f.querySelector('[name=unknown]').checked&&!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(g('time'))){const el=f.querySelector('[name=time]');el.setCustomValidity('Įrašyk laiką 24 valandų formatu, pvz. 08:50.');el.reportValidity();throw Error('Patikrink gimimo laiką.')}
 data[f.dataset.person]={name:g('name'),date:g('date'),time:f.querySelector('[name=unknown]').checked?'':g('time'),city:g('city'),country:g('country'),place_id:g('place_id'),gender:g('gender')};
 }
 data.issues=[...form.querySelectorAll('[name=issues]:checked')].map(x=>x.value);data.situation=form.elements.situation.value;
 if(isSample){data.synthetic_data_confirmed=true;}
 const r=await json(isSample?'/api/sample':'/api/preview',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
 if(isSample){
 const out=document.querySelector('#sample-sections');out.replaceChildren();document.querySelector('#sample-heading').textContent=r.title;
 for(const sec of r.sections){const article=document.createElement('article');article.className='chapter sample-chapter';const h=document.createElement('h3');h.textContent=sec.index+'. '+sec.title;article.append(h);for(const line of sec.text.split('\n').filter(Boolean)){const p=document.createElement('p');p.textContent=line;article.append(p)}if(sec.index===8){for(const d of r.dialogues){const block=document.createElement('div');block.className='example';for(const [k,label] of [['situation','Situacija'],['avoid','Venk'],['say','Pabandyk'],['why','Kodėl']]){const p=document.createElement('p');p.textContent=label+': '+d[k];block.append(p)}article.append(block)}}out.append(article)}
 document.querySelector('#sample-result').hidden=false;document.querySelector('#sample-result').scrollIntoView();status.textContent='';return;
 }
 document.querySelector('#age').textContent=r.age.years===0?'Vaiko amžius – '+r.age.months+' mėn.':'Vaiko amžius – '+r.age.years+' m.';
 for(const k of ['intro','strength','difference','stage','tip','basis'])document.querySelector('#'+k).textContent=r[k]||'';
 document.querySelector('#notes').textContent=r.notes.join(' ');document.querySelector('#result').hidden=false;document.querySelector('#result').scrollIntoView();status.textContent='';
 }catch(e){if(e.body?.choices){const f=form.querySelector('[data-person="'+e.body.field+'"]');const s=f.querySelector('[name=place_id]');s.replaceChildren(new Option('Pasirink miestą',''),...e.body.choices.map(x=>new Option(x.label,x.id)));s.required=true;s.closest('label').hidden=false;s.scrollIntoView({block:'center'});s.focus()}status.textContent=e.message;}finally{button.disabled=false}
});