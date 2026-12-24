"use client";
import {useEffect,useState} from "react";
import {Home,Waves,FlaskConical,NotebookPen,Bell,Settings,LogOut,Images,ShieldCheck} from "lucide-react";
import {createClient,isSupabaseConfigured} from "@/lib/supabase/client";
import AquariumsModule,{type Aquarium} from "@/components/AquariumsModule";
import MeasurementsPage from "@/components/MeasurementsPage";
import EquipmentModule from "@/components/EquipmentModule";
import EquipmentCardEnhancer from "@/components/EquipmentCardEnhancer";
import PlantsModule from "@/components/PlantsModule";
import LivestockModule from "@/components/LivestockModule";
import FertilizersModule from "@/components/FertilizersModule";
import SafeFertilizerRecommendations from "@/components/SafeFertilizerRecommendations";
import FertilizerUserDataPanel from "@/components/FertilizerUserDataPanel";
import FertilizerPhotoEnhancer from "@/components/FertilizerPhotoEnhancer";
import MaintenanceSection from "@/components/MaintenanceSection";
import TasksModule from "@/components/TasksModule";
import SettingsModule from "@/components/SettingsModule";
import DashboardModule from "@/components/DashboardModule";
import PhotoDiaryModule from "@/components/PhotoDiaryModule";
import FeedbackBubble from "@/components/FeedbackBubble";
import PhControllerSettings from "@/components/PhControllerSettings";
import WaterChangeRetestAlerts from "@/components/WaterChangeRetestAlerts";
import CatalogCorrectionPanel from "@/components/CatalogCorrectionPanel";
import AdminCatalogModule from "@/components/AdminCatalogModule";
import AdminFertilizerUserSubmissions from "@/components/AdminFertilizerUserSubmissions";
import AdminCatalogDetailProposals from "@/components/AdminCatalogDetailProposals";
import AdminErrorLogs from "@/components/AdminErrorLogs";
import AdminUserStats from "@/components/AdminUserStats";
import AdminFeedback from "@/components/AdminFeedback";

const baseNav=[["Prehľad",Home],["Akvárium",Waves],["Fotodenník",Images],["Merania",FlaskConical],["Údržba",NotebookPen],["Úlohy",Bell],["Nastavenia",Settings]] as const;
type AquariumTab='Základné údaje'|'Rastliny'|'Osádka'|'Technika'|'Hnojivá';
const sleep=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms));

export default function App(){
 const[page,setPage]=useState("Prehľad");
 const[aquariumTab,setAquariumTab]=useState<AquariumTab>('Základné údaje');
 const[email,setEmail]=useState("");
 const[displayName,setDisplayName]=useState("");
 const[userId,setUserId]=useState("");
 const[aquariums,setAquariums]=useState<Aquarium[]>([]);
 const[msg,setMsg]=useState("");
 const[isAdmin,setIsAdmin]=useState(false);

 useEffect(()=>{
  let cancelled=false;
  (async()=>{
   if(!isSupabaseConfigured())return;
   const s=createClient();
   await s.auth.getSession();
   let userResult=await s.auth.getUser();
   if(userResult.error){
    const refreshed=await s.auth.refreshSession();
    if(refreshed.error)return;
    userResult=await s.auth.getUser();
   }
   const u=userResult.data.user;
   if(!u||cancelled)return;
   setEmail(u.email||"");
   setUserId(u.id);

   const loadDataOnce=async()=>Promise.all([
    s.from("aquariums").select("id,name,net_volume_l,aquarium_type,water_type,water_source,substrate_name,target_temperature_c,height_cm,setup_date,dosing_profile").order("created_at"),
    s.from("profiles").select("role,display_name").eq("id",u.id).maybeSingle()
   ]);

   const loadData=async()=>{
    let result=await loadDataOnce();
    for(let attempt=1;attempt<3&&(result[0].error||result[1].error);attempt++){
     const authExpired=(result[0].error&&(result[0].error as any).code==='PGRST301')||(result[1].error&&(result[1].error as any).code==='PGRST301');
     if(authExpired){
      const refreshed=await s.auth.refreshSession();
      if(refreshed.error)break;
     }
     await sleep(attempt===1?500:1200);
     if(cancelled)break;
     result=await loadDataOnce();
    }
    return result;
   };

   const[aq,profile]=await loadData();
   if(cancelled)return;
   if(aq.error)setMsg('Údaje akvárií sa nepodarilo načítať ani po opakovanom pokuse. Skús to znova o chvíľu.');
   else{
    setAquariums((aq.data||[]) as Aquarium[]);
    setMsg('');
   }
   const name=profile.data?.display_name?.trim()||u.user_metadata?.name?.trim()||'Používateľ';
   setDisplayName(name);
   const admin=!profile.error&&profile.data?.role==="admin";
   setIsAdmin(admin);
   if(admin){
    for(let attempt=0;attempt<3;attempt++){
     try{
      const response=await fetch("/api/admin/catalog-bootstrap",{method:"POST"});
      if(response.ok)break;
     }catch{}
     if(attempt<2)await sleep(attempt===0?500:1200);
    }
   }
  })();
  return()=>{cancelled=true};
 },[]);

 async function logout(){await createClient().auth.signOut();location.href="/"}
 const nav=isAdmin?[...baseNav,["Admin",ShieldCheck] as const]:baseNav;
 const tabClass=aquariumTab==='Základné údaje'?'basic':aquariumTab==='Rastliny'?'plants':aquariumTab==='Osádka'?'livestock':aquariumTab==='Technika'?'equipment':'fertilizers';
 let body:React.ReactNode;
 if(page==="Prehľad")body=<><DashboardModule aquariums={aquariums} displayName={displayName}/><WaterChangeRetestAlerts aquariums={aquariums}/></>;
 else if(page==="Akvárium")body=<div className="v1-aquarium-workspace"><div className="v1-aquarium-tabs">{(['Základné údaje','Rastliny','Osádka','Technika','Hnojivá'] as AquariumTab[]).map(t=><button key={t} className={aquariumTab===t?'active':''} onClick={()=>setAquariumTab(t)}>{t}</button>)}</div><div className={`v1-aquarium-content v1-${tabClass}`}>{aquariumTab==='Základné údaje'?<AquariumsModule userId={userId} data={aquariums} setData={setAquariums}/>:aquariumTab==='Rastliny'?<><PlantsModule aquariums={aquariums}/><CatalogCorrectionPanel entityType="plant"/></>:aquariumTab==='Osádka'?<><LivestockModule aquariums={aquariums}/><CatalogCorrectionPanel entityType="livestock"/></>:aquariumTab==='Technika'?<><EquipmentModule aquariums={aquariums}/><EquipmentCardEnhancer aquariums={aquariums}/><PhControllerSettings aquariums={aquariums}/><CatalogCorrectionPanel entityType="equipment"/></>:<><FertilizersModule aquariums={aquariums}/><SafeFertilizerRecommendations aquariums={aquariums}/><FertilizerUserDataPanel aquariums={aquariums}/><FertilizerPhotoEnhancer aquariums={aquariums}/></>}</div></div>;
 else if(page==="Fotodenník")body=<div className="photo-diary-v1"><PhotoDiaryModule aquariums={aquariums}/></div>;
 else if(page==="Merania")body=<div className="measurements-v1"><MeasurementsPage aquariums={aquariums}/></div>;
 else if(page==="Údržba")body=<MaintenanceSection aquariums={aquariums}/>;
 else if(page==="Úlohy")body=<TasksModule aquariums={aquariums}/>;
 else if(page==="Nastavenia")body=<SettingsModule email={email} displayName={displayName} onDisplayNameChange={setDisplayName} aquariums={aquariums}/>;
 else if(page==="Admin"&&isAdmin)body=<><AdminUserStats/><AdminFeedback/><AdminErrorLogs/><AdminFertilizerUserSubmissions/><AdminCatalogDetailProposals/><AdminCatalogModule/></>;
 else body=null;

 return <div className="app"><aside><div className="logo"><span className="duoakva-brand-logo" aria-label="DuoAkva Diary"><img src="https://cdn.myshoptet.com/usr/www.duoakva.sk/user/logos/duoakva-logo-light-header.png" alt="DuoAkva" width={980} height={358}/><b>Diary</b></span></div>{nav.map(([n,I])=><button className={page===n?"on":""} aria-current={page===n?"page":undefined} key={n} onClick={()=>setPage(n)}><I size={18}/>{n}</button>)}{email&&<button onClick={logout}><LogOut size={18}/>Odhlásiť</button>}</aside><main><header><div><small>DUOAKVA DIARY</small><h1>{page}</h1></div>{displayName&&<span className="account">{displayName}</span>}</header>{msg&&<div className="notice">{msg}</div>}{body}<footer className="app-legal-footer"><div>© {new Date().getFullYear()} Duo R&amp;M s. r. o. · DuoAkva Diary · Všetky práva vyhradené.</div><div>Duo R&amp;M s. r. o. · IČO 53658132 · <a href="mailto:info@duoakva.sk">info@duoakva.sk</a></div><div><a href="/prevadzkovatel">Prevádzkovateľ</a><a href="/ochrana-osobnych-udajov">Ochrana osobných údajov</a><a href="/cookies">Cookies</a><a href="/podmienky-pouzivania">Podmienky používania</a></div></footer></main><FeedbackBubble userId={userId} email={email} page={page}/></div>
}
