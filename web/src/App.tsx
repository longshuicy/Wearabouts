import { useEffect } from "react";
import { Navigate, Route, Routes, useLocation } from "react-router-dom";
import { AiConfirmProvider } from "./components/AiConfirm";
import { Nav } from "./components/Nav";
import { BuildProvider } from "./data/BuildProvider";
import { WardrobeProvider } from "./data/WardrobeProvider";
import Lookbook from "./pages/Lookbook";
import LookEditor from "./pages/LookEditor";
import OutfitDetail from "./pages/OutfitDetail";
import Day from "./pages/Day";
import Wardrobe from "./pages/Wardrobe";
import Magazine from "./pages/Magazine";
import Settings from "./pages/Settings";
import Week from "./pages/Week";
import { StoreProvider } from "./store/store";
import { ForecastProvider } from "./weather/ForecastProvider";

function ScrollToTop() {
  const { pathname } = useLocation();
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [pathname]);
  return null;
}

export default function App() {
  return (
    <WardrobeProvider>
      {(data) => (
        <StoreProvider config={data?.config ?? null} remote={data?.planner}>
          <ForecastProvider config={data?.config ?? null}>
            <ScrollToTop />
            <Nav />
            <main className="main">
              <BuildProvider>
                <AiConfirmProvider>
                  <Routes>
                    <Route path="/" element={<Navigate to="/week" replace />} />
                    <Route path="/day/:date" element={<Day />} />
                    <Route path="/today" element={<Day />} />
                    <Route path="/week" element={<Week />} />
                    <Route path="/lookbook" element={<Lookbook />} />
                    <Route path="/outfit/:id" element={<OutfitDetail />} />
                    <Route path="/outfit/:id/edit" element={<LookEditor />} />
                    <Route path="/look/new" element={<LookEditor />} />
                    <Route path="/wardrobe" element={<Wardrobe />} />
                    <Route path="/magazine" element={<Magazine />} />
                    <Route path="/settings" element={<Settings />} />
                    <Route path="*" element={<Navigate to="/week" replace />} />
                  </Routes>
                </AiConfirmProvider>
              </BuildProvider>
            </main>
          </ForecastProvider>
        </StoreProvider>
      )}
    </WardrobeProvider>
  );
}
