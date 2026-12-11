import { Route, Routes } from 'react-router-dom'
import {
  AuthGate,
  RequireAnonymous,
  RequireAuth,
} from './components/auth/AuthGate'
import LibraryBootstrap from './services/libraryPersistence/LibraryBootstrap'
import MainLayout from './layouts/MainLayout'
import CatalogDetail from './pages/CatalogDetail'
import Home from './pages/Home'
import Library from './pages/Library'
import LibraryBrowse from './pages/LibraryBrowse'
import LibraryFolder from './pages/LibraryFolder'
import Login from './pages/Login'
import Profile from './pages/Profile'
import QueuePage from './pages/Queue'
import Register from './pages/Register'
import ForgotPassword from './pages/ForgotPassword'
import ResetPassword from './pages/ResetPassword'
import AlbumPage from './pages/AlbumPage'
import ArtistPage from './pages/ArtistPage'
import Search from './pages/Search'
import Sources from './pages/Sources'
import Wave from './pages/Wave'
import DevVkWidgetScenarioPage from './dev/vkWidgetScenario/DevVkWidgetScenarioPage.tsx'

function App() {
  return (
    <AuthGate>
      <LibraryBootstrap />
      <Routes>
        <Route path="forgot-password" element={<ForgotPassword />} />
        <Route path="reset-password" element={<ResetPassword />} />
        <Route element={<RequireAnonymous />}>
          <Route path="login" element={<Login />} />
          <Route path="register" element={<Register />} />
        </Route>
        {import.meta.env.DEV ? (
          <Route
            path="dev/vk-widget-scenario"
            element={<DevVkWidgetScenarioPage />}
          />
        ) : null}
        <Route element={<RequireAuth />}>
          <Route element={<MainLayout />}>
            <Route index element={<Home stage="sorting" />} />
            <Route path="wave" element={<Wave />} />
            <Route path="search" element={<Search />} />
            <Route
              path="search/artists/:sourceId/:artistId"
              element={<ArtistPage />}
            />
            <Route
              path="search/albums/:sourceId/:albumId"
              element={<AlbumPage />}
            />
            <Route path="library" element={<Library />} />
            <Route path="library/browse" element={<LibraryBrowse />} />
            <Route path="library/swipes" element={<LibraryFolder folderId="swipes" />} />
            <Route
              path="library/favorites"
              element={<LibraryFolder folderId="favorites" />}
            />
            <Route
              path="library/my-music"
              element={<LibraryFolder folderId="my-music" />}
            />
            <Route path="library/catalogs/:catalogId" element={<CatalogDetail />} />
            <Route path="queue" element={<QueuePage />} />
            <Route path="profile" element={<Profile />} />
            <Route path="sources" element={<Sources />} />
          </Route>
        </Route>
      </Routes>
    </AuthGate>
  )
}

export default App
