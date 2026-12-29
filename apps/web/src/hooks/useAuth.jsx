import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react';
import {
  getStoredToken,
  setStoredToken,
  setUnauthorizedHandler,
} from '../services/api.js';
import { identityApi } from '../services/identity.api.js';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [token, setToken] = useState(() => getStoredToken());
  const [user, setUser] = useState(null);
  const [tenants, setTenants] = useState([]);
  const [loading, setLoading] = useState(Boolean(getStoredToken()));
  const [authNotice, setAuthNotice] = useState(null);

  const clearSession = useCallback((notice = null) => {
    setStoredToken(null);
    setToken(null);
    setUser(null);
    setTenants([]);
    setAuthNotice(notice);
  }, []);

  const refreshProfile = useCallback(async () => {
    const activeToken = getStoredToken();
    if (!activeToken) {
      setUser(null);
      setTenants([]);
      setLoading(false);
      return null;
    }

    try {
      const [meData, myTenants] = await Promise.all([
        identityApi.me(),
        identityApi.listMyTenants().catch(() => []),
      ]);
      setUser(meData);
      setTenants(Array.isArray(myTenants) ? myTenants : []);
      setAuthNotice(null);
      return meData;
    } catch (err) {
      if (err?.status === 401 || err?.status === 403) {
        clearSession('نشست کاربری شما منقضی شده است. لطفاً دوباره وارد شوید.');
      }
      return null;
    } finally {
      setLoading(false);
    }
  }, [clearSession]);

  const refreshTenants = useCallback(async () => {
    if (!getStoredToken()) return [];
    const data = await identityApi.listMyTenants();
    const list = Array.isArray(data) ? data : [];
    setTenants(list);
    return list;
  }, []);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      clearSession('نشست کاربری شما معتبر نیست یا منقضی شده است.');
    });
    return () => setUnauthorizedHandler(null);
  }, [clearSession]);

  useEffect(() => {
    if (token) {
      refreshProfile();
    } else {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const login = useCallback(async (credentials) => {
    const res = await identityApi.login(credentials);
    setStoredToken(res.accessToken);
    setToken(res.accessToken);
    setUser(res.user);
    setAuthNotice(null);
    try {
      const myTenants = await identityApi.listMyTenants();
      setTenants(Array.isArray(myTenants) ? myTenants : []);
    } catch {
      setTenants([]);
    }
    return res;
  }, []);

  const register = useCallback(async (payload) => {
    const res = await identityApi.register(payload);
    setStoredToken(res.accessToken);
    setToken(res.accessToken);
    setUser(res.user);
    setTenants([]);
    setAuthNotice(null);
    return res;
  }, []);

  const logout = useCallback(() => {
    clearSession(null);
  }, [clearSession]);

  const getTenantMembership = useCallback(
    (tenantId) => tenants.find((item) => item.id === tenantId) || null,
    [tenants],
  );

  const value = useMemo(
    () => ({
      token,
      user,
      tenants,
      loading,
      authNotice,
      clearAuthNotice: () => setAuthNotice(null),
      isAuthenticated: Boolean(token && user),
      isPlatformAdmin: user?.systemRole === 'PLATFORM_ADMIN',
      login,
      register,
      logout,
      refreshProfile,
      refreshTenants,
      getTenantMembership,
    }),
    [
      token,
      user,
      tenants,
      loading,
      authNotice,
      login,
      register,
      logout,
      refreshProfile,
      refreshTenants,
      getTenantMembership,
    ],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used within AuthProvider');
  }
  return ctx;
}
