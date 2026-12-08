import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { PageHeader } from '../../../components/layout/PageHeader';
import { HierarchyBreadcrumb, HierarchyCrumbItem } from '../../../components/hierarchy/HierarchyBreadcrumb';
import { Card } from '../../../components/ui/Card';
import { Button } from '../../../components/ui/Button';
import { Badge, StatusBadge } from '../../../components/ui/Badge';
import { Alert } from '../../../components/ui/Alert';
import { Skeleton } from '../../../components/ui/Skeleton';
import { EmptyState } from '../../../components/ui/EmptyState';
import {
  hierarchyService,
  HierarchyTreeNode,
  ReportShopItem,
  ReportCustomerItem,
  ReportCouponItem,
  ReportInvoiceItem,
  ReportOverviewData,
} from '../../../services/hierarchyService';
import { formatISTDate } from '../../../utils/timezone';
import { hierarchyMemberName } from '../../../utils/diamondName';
import {
  getHierarchyRoleLabel,
  getHierarchyShortLabel,
  getHierarchyDetailTabs,
  HierarchyTabCounts,
} from '../../../config/hierarchyRoles';
import { levelLabel, levelPluralLabel } from '../../../utils/levelLabels';
import {
  Search,
  Filter,
  ArrowLeft,
  ChevronRight,
  RefreshCw,
  Users,
  Store,
  Ticket,
  FileText,
  Phone,
  Mail,
  Calendar,
  MapPin,
  ShieldCheck,
  Award,
  CheckCircle2,
  Clock,
  AlertCircle,
  Briefcase,
  Layers,
  ExternalLink,
  ChevronDown,
  Building2,
  IndianRupee,
  UserPlus,
} from 'lucide-react';
import AddChildUserModal from '../../../components/hierarchy/dashboard/AddChildUserModal';
import { exportToExcel, buildExportFilename } from '../../../utils/excelExport';
import { AdminExcelExportButton } from '../../../components/admin/AdminExcelExportButton';

type DrillLevel = 'ZSM_ROOT' | 'ZSM' | 'RSM' | 'ASM' | 'BSM' | 'SHOP' | 'CUSTOMER';

interface SubtreeStats {
  rsms: number;
  asms: number;
  bsms: number;
  shops: number;
  customers: number;
  coupons: number;
}

/** "Diamond — Sandip Karale", "Platinum — Ashwath Deshmukh": level + the person's name. */
const memberName = (n: Pick<HierarchyTreeNode, 'role' | 'name' | 'full_name'>) =>
  hierarchyMemberName(n.role, n.name, n.full_name);

const LIST_PAGE_SIZE = 50;

export const HierarchyTreePage: React.FC = () => {
  const location = useLocation();
  const navigate = useNavigate();

  // Root tree state
  const [tree, setTree] = useState<HierarchyTreeNode[]>([]);
  const [loadingTree, setLoadingTree] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Cache for ZSM table aggregate stats { [zsmId: number]: SubtreeStats }
  const [zsmStatsMap, setZsmStatsMap] = useState<Record<number, SubtreeStats>>({});

  // Search & Filter state for ZSM Table
  const [searchTerm, setSearchTerm] = useState('');
  const [statusFilter, setStatusFilter] = useState('All');
  const [exportingZsms, setExportingZsms] = useState(false);

  const handleExportZsmsExcel = async () => {
    if (filteredZsms.length === 0) return;
    setExportingZsms(true);
    try {
      const rows = filteredZsms.map((z, idx) => {
        const stats = zsmStatsMap[z.id];
        return [
          idx + 1,
          z.id,
          z.name || '—',
          z.full_name || '—',
          z.phone || '—',
          z.email || '—',
          z.status || 'Active',
          stats?.rsms ?? 0,
          stats?.asms ?? 0,
          stats?.bsms ?? 0,
          stats?.shops ?? 0,
          stats?.customers ?? 0,
          stats?.coupons ?? 0,
          z.created_at ? formatISTDate(z.created_at) : '—'
        ];
      });

      await exportToExcel({
        filename: buildExportFilename('Hierarchy_Diamond_Tree', 'All'),
        sheetName: 'Diamond Managers',
        title: 'B.J. DHANLAKSHMI MAHAEVENTS — HIERARCHY DIAMOND DIRECTORY',
        subtitle: `Total Diamonds: ${filteredZsms.length} | Status Filter: ${statusFilter}`,
        columns: [
          { header: '#', width: 8, align: 'center' },
          { header: 'Diamond ID', width: 14, align: 'center' },
          { header: 'Username', width: 20 },
          { header: 'Full Name', width: 24 },
          { header: 'Phone', width: 16, align: 'center' },
          { header: 'Email', width: 24 },
          { header: 'Status', width: 14, align: 'center' },
          { header: levelPluralLabel('RSM'), width: 12, align: 'right' },
          { header: levelPluralLabel('ASM'), width: 12, align: 'right' },
          { header: levelPluralLabel('BSM'), width: 12, align: 'right' },
          { header: 'Shops', width: 12, align: 'right' },
          { header: 'Customers', width: 14, align: 'right' },
          { header: 'Coupons', width: 14, align: 'right' },
          { header: 'Registered', width: 16, align: 'center' }
        ],
        rows
      });
    } catch (err: any) {
      alert(err.message || 'Failed to export Diamond tree to Excel');
    } finally {
      setExportingZsms(false);
    }
  };

  // Selected Entities for Drill-Down
  const [selectedZsm, setSelectedZsm] = useState<HierarchyTreeNode | null>(null);
  const [selectedRsm, setSelectedRsm] = useState<HierarchyTreeNode | null>(null);
  const [selectedAsm, setSelectedAsm] = useState<HierarchyTreeNode | null>(null);
  const [selectedBsm, setSelectedBsm] = useState<HierarchyTreeNode | null>(null);
  const [selectedShopId, setSelectedShopId] = useState<number | null>(null);
  const [selectedCustomerId, setSelectedCustomerId] = useState<number | null>(null);

  // Active Tab for Selected View
  const [activeTab, setActiveTab] = useState<string>('overview');

  // Add BSM Modal (when selecting an ASM node in tree)
  const [addBsmModalOpen, setAddBsmModalOpen] = useState(false);

  // Manager Overview Report Cache
  const [managerOverview, setManagerOverview] = useState<ReportOverviewData | null>(null);
  const [loadingOverview, setLoadingOverview] = useState(false);

  // Subordinate Tab Data (Shops, Customers, Coupons, Invoices)
  const [shopsList, setShopsList] = useState<ReportShopItem[]>([]);
  const [loadingShops, setLoadingShops] = useState(false);

  const [customersList, setCustomersList] = useState<ReportCustomerItem[]>([]);
  const [loadingCustomers, setLoadingCustomers] = useState(false);

  // Server-side pagination of the scoped Shops / Customers tabs
  const [shopsPage, setShopsPage] = useState(1);
  const [shopsTotal, setShopsTotal] = useState(0);
  const [customersPage, setCustomersPage] = useState(1);
  const [customersTotal, setCustomersTotal] = useState(0);

  // Selected Shop Details Cache
  const [shopDetail, setShopDetail] = useState<any | null>(null);
  const [loadingShopDetail, setLoadingShopDetail] = useState(false);

  const [shopCustomers, setShopCustomers] = useState<ReportCustomerItem[]>([]);
  const [loadingShopCustomers, setLoadingShopCustomers] = useState(false);

  const [shopCoupons, setShopCoupons] = useState<ReportCouponItem[]>([]);
  const [loadingCoupons, setLoadingCoupons] = useState(false);

  const [shopInvoices, setShopInvoices] = useState<ReportInvoiceItem[]>([]);
  const [loadingInvoices, setLoadingInvoices] = useState(false);

  // Selected Customer Details Cache
  const [customerDetail, setCustomerDetail] = useState<any | null>(null);
  const [loadingCustomerDetail, setLoadingCustomerDetail] = useState(false);

  // Helper to find a node by ID in tree
  const findNode = useCallback((nodes: HierarchyTreeNode[], id: number): HierarchyTreeNode | null => {
    for (const node of nodes) {
      if (node.id === id) return node;
      if (node.children?.length) {
        const found = findNode(node.children, id);
        if (found) return found;
      }
    }
    return null;
  }, []);

  // Compute descendant count from tree structure
  const countSubtreeRoles = useCallback((node: HierarchyTreeNode) => {
    let rsms = 0;
    let asms = 0;
    let bsms = 0;
    const walk = (curr: HierarchyTreeNode) => {
      if (!curr.children) return;
      for (const c of curr.children) {
        if (c.role === 'RSM') rsms++;
        else if (c.role === 'ASM') asms++;
        else if (c.role === 'BSM') bsms++;
        walk(c);
      }
    };
    walk(node);
    return { rsms, asms, bsms };
  }, []);

  // 1. Initial Load: Fetch Hierarchy Tree
  const loadTreeData = async () => {
    setLoadingTree(true);
    setError(null);
    try {
      const res = await hierarchyService.getHierarchyTree();
      if (res.success && res.data) {
        const roots = res.data.tree || [];
        setTree(roots);

        // Fetch real overview stats for each root ZSM in parallel
        const statsPromises = roots.map(async (zsm) => {
          const roles = countSubtreeRoles(zsm);
          try {
            const ovRes = await hierarchyService.getOverviewReport({ user_id: zsm.id });
            if (ovRes.success && ovRes.data?.overview) {
              const ov = ovRes.data.overview;
              return {
                id: zsm.id,
                stats: {
                  rsms: ov.hierarchy?.rsm ?? roles.rsms,
                  asms: ov.hierarchy?.asm ?? roles.asms,
                  bsms: ov.hierarchy?.bsm ?? roles.bsms,
                  shops: ov.shops?.total ?? 0,
                  customers: ov.customers?.total ?? 0,
                  coupons: ov.coupons?.total ?? 0,
                },
              };
            }
          } catch {
            // fallback to tree counts
          }
          return {
            id: zsm.id,
            stats: {
              rsms: roles.rsms,
              asms: roles.asms,
              bsms: roles.bsms,
              shops: 0,
              customers: 0,
              coupons: 0,
            },
          };
        });

        const statsResults = await Promise.all(statsPromises);
        const map: Record<number, SubtreeStats> = {};
        statsResults.forEach((item) => {
          map[item.id] = item.stats;
        });
        setZsmStatsMap(map);
      } else {
        setError(res.message || 'Failed to retrieve hierarchy tree');
      }
    } catch (err: any) {
      setError(err.message || 'Failed to connect to hierarchy service');
    } finally {
      setLoadingTree(false);
    }
  };

  useEffect(() => {
    loadTreeData();
  }, []);

  // Determine current active level
  const currentLevel: DrillLevel = useMemo(() => {
    if (selectedCustomerId) return 'CUSTOMER';
    if (selectedShopId) return 'SHOP';
    if (selectedBsm) return 'BSM';
    if (selectedAsm) return 'ASM';
    if (selectedRsm) return 'RSM';
    if (selectedZsm) return 'ZSM';
    return 'ZSM_ROOT';
  }, [selectedCustomerId, selectedShopId, selectedBsm, selectedAsm, selectedRsm, selectedZsm]);

  // Determine active manager node (if at ZSM, RSM, ASM, or BSM level)
  const activeManagerNode = useMemo(() => {
    if (selectedBsm) return selectedBsm;
    if (selectedAsm) return selectedAsm;
    if (selectedRsm) return selectedRsm;
    if (selectedZsm) return selectedZsm;
    return null;
  }, [selectedBsm, selectedAsm, selectedRsm, selectedZsm]);

  // Helper to find a node's parent in the tree
  const findParentNode = useCallback((rootNodes: HierarchyTreeNode[], childId: number): HierarchyTreeNode | null => {
    for (const node of rootNodes) {
      if (node.children?.some(c => c.id === childId)) return node;
      if (node.children?.length) {
        const found = findParentNode(node.children, childId);
        if (found) return found;
      }
    }
    return null;
  }, []);

  // Helper to find the root ZSM for any descendant node in the tree
  const findRootZsm = useCallback((rootNodes: HierarchyTreeNode[], targetId: number): HierarchyTreeNode | null => {
    for (const zsm of rootNodes) {
      if (zsm.id === targetId) return zsm;
      const walk = (curr: HierarchyTreeNode): boolean => {
        if (curr.id === targetId) return true;
        if (curr.children?.length) {
          return curr.children.some(c => walk(c));
        }
        return false;
      };
      if (walk(zsm)) return zsm;
    }
    return null;
  }, []);

  // Helper function to recursively collect all descendant nodes matching a target role
  const getSubtreeManagersByRole = useCallback((root: HierarchyTreeNode | null, targetRole: 'ZSM' | 'RSM' | 'ASM' | 'BSM'): HierarchyTreeNode[] => {
    if (!root) return [];
    if (targetRole === 'ZSM') {
      return root.role === 'ZSM' ? [root] : [];
    }
    if (!root.children) return [];
    const results: HierarchyTreeNode[] = [];
    const traverse = (node: HierarchyTreeNode) => {
      if (!node.children) return;
      for (const child of node.children) {
        if (child.role === targetRole) {
          results.push(child);
        }
        traverse(child);
      }
    };
    traverse(root);
    return results;
  }, []);

  // Filter root ZSMs by search term and status (Strictly role === 'ZSM')
  const filteredZsms = useMemo(() => {
    return tree.filter((node) => {
      // Authoritative filter: Diamond Managers tab/view must strictly have role === 'ZSM'
      if (node.role !== 'ZSM') return false;

      const matchesSearch =
        !searchTerm ||
        node.name.toLowerCase().includes(searchTerm.toLowerCase()) ||
        (node.email && node.email.toLowerCase().includes(searchTerm.toLowerCase())) ||
        (node.phone && node.phone.includes(searchTerm));

      const matchesStatus =
        statusFilter === 'All' || node.status.toLowerCase() === statusFilter.toLowerCase();

      return matchesSearch && matchesStatus;
    });
  }, [tree, searchTerm, statusFilter]);

  // Compute scoped descendant lists for the currently active manager node
  const zsmDescendants = useMemo(() => {
    return activeManagerNode ? getSubtreeManagersByRole(activeManagerNode, 'ZSM') : filteredZsms;
  }, [activeManagerNode, getSubtreeManagersByRole, filteredZsms]);

  const rsmDescendants = useMemo(() => {
    return activeManagerNode ? getSubtreeManagersByRole(activeManagerNode, 'RSM') : [];
  }, [activeManagerNode, getSubtreeManagersByRole]);

  const asmDescendants = useMemo(() => {
    return activeManagerNode ? getSubtreeManagersByRole(activeManagerNode, 'ASM') : [];
  }, [activeManagerNode, getSubtreeManagersByRole]);

  const bsmDescendants = useMemo(() => {
    return activeManagerNode ? getSubtreeManagersByRole(activeManagerNode, 'BSM') : [];
  }, [activeManagerNode, getSubtreeManagersByRole]);

  // Dynamic tab counts based on actual scoped descendants
  const detailTabCounts: HierarchyTabCounts = useMemo(() => ({
    zsm: zsmDescendants.length,
    rsm: rsmDescendants.length,
    asm: asmDescendants.length,
    bsm: bsmDescendants.length,
    shops: managerOverview?.shops?.total ?? 0,
    customers: managerOverview?.customers?.total ?? 0,
  }), [zsmDescendants.length, rsmDescendants.length, asmDescendants.length, bsmDescendants.length, managerOverview]);

  // Authoritative dynamic tab definitions for the active manager's role
  const managerDetailTabs = useMemo(() => {
    if (!activeManagerNode) return [];
    return getHierarchyDetailTabs(activeManagerNode.role, detailTabCounts);
  }, [activeManagerNode, detailTabCounts]);

  // Synchronize URL query parameters with state
  const syncUrlParams = useCallback((paramsObj: Record<string, string | null>) => {
    const searchParams = new URLSearchParams(location.search);
    Object.entries(paramsObj).forEach(([k, v]) => {
      if (v === null) searchParams.delete(k);
      else searchParams.set(k, v);
    });
    const qs = searchParams.toString();
    navigate(qs ? `?${qs}` : location.pathname, { replace: true });
  }, [location.search, location.pathname, navigate]);

  // Auto-switch to 'overview' if the current tab is no longer valid for the active manager's role
  useEffect(() => {
    if (!activeManagerNode) return;
    const validTabIds = managerDetailTabs.map((t) => t.id as string);
    if (validTabIds.length > 0 && !validTabIds.includes(activeTab)) {
      setActiveTab('overview');
      syncUrlParams({ tab: 'overview' });
    }
  }, [activeManagerNode, managerDetailTabs, activeTab, syncUrlParams]);

  // Restore state from URL query parameters when tree is loaded
  useEffect(() => {
    if (tree.length === 0) return;
    const params = new URLSearchParams(location.search);
    const zsmId = params.get('zsm') ? Number(params.get('zsm')) : null;
    const rsmId = params.get('rsm') ? Number(params.get('rsm')) : null;
    const asmId = params.get('asm') ? Number(params.get('asm')) : null;
    const bsmId = params.get('bsm') ? Number(params.get('bsm')) : null;
    const shopId = params.get('shop') ? Number(params.get('shop')) : null;
    const custId = params.get('customer') ? Number(params.get('customer')) : null;
    const tabParam = params.get('tab') || 'overview';

    if (zsmId) {
      const zsmNode = findNode(tree, zsmId);
      setSelectedZsm(zsmNode);
      if (rsmId && zsmNode) {
        const rsmNode = findNode(zsmNode.children || [], rsmId);
        setSelectedRsm(rsmNode);
        if (asmId && rsmNode) {
          const asmNode = findNode(rsmNode.children || [], asmId);
          setSelectedAsm(asmNode);
          if (bsmId && asmNode) {
            const bsmNode = findNode(asmNode.children || [], bsmId);
            setSelectedBsm(bsmNode);
          }
        }
      }
    }
    if (shopId) setSelectedShopId(shopId);
    if (custId) setSelectedCustomerId(custId);
    setActiveTab(tabParam);
  }, [tree, findNode]);

  // Fetch overview whenever activeManagerNode changes
  useEffect(() => {
    if (!activeManagerNode) {
      setManagerOverview(null);
      return;
    }
    let cancelled = false;
    // Never keep the previous member's numbers while (or if failing) loading this one
    setManagerOverview(null);
    setShopsPage(1);
    setCustomersPage(1);
    const fetchOverview = async () => {
      setLoadingOverview(true);
      try {
        const res = await hierarchyService.getOverviewReport({ user_id: activeManagerNode.id });
        if (!cancelled && res.success && res.data?.overview) {
          setManagerOverview(res.data.overview);
        }
      } catch {
        // silent catch
      } finally {
        if (!cancelled) setLoadingOverview(false);
      }
    };
    fetchOverview();
    return () => { cancelled = true; };
  }, [activeManagerNode]);

  // Fetch shops whenever activeManagerNode changes and activeTab is 'shops'
  useEffect(() => {
    if (!activeManagerNode || activeTab !== 'shops') return;
    let cancelled = false;
    const fetchShops = async () => {
      setLoadingShops(true);
      try {
        const res = await hierarchyService.getShopsReport({
          user_id: activeManagerNode.id,
          page: shopsPage,
          limit: LIST_PAGE_SIZE,
        });
        if (!cancelled && res.success && res.data) {
          setShopsList(res.data.data || []);
          setShopsTotal(Number((res.data as any).pagination?.total ?? (res.data.data || []).length));
        }
      } catch {
        if (!cancelled) { setShopsList([]); setShopsTotal(0); }
      } finally {
        if (!cancelled) setLoadingShops(false);
      }
    };
    fetchShops();
    return () => { cancelled = true; };
  }, [activeManagerNode, activeTab, shopsPage]);

  // Fetch customers whenever activeManagerNode changes and activeTab is 'customers' (only at manager levels, not shop level)
  useEffect(() => {
    if (!activeManagerNode || selectedShopId || activeTab !== 'customers') return;
    let cancelled = false;
    const fetchCusts = async () => {
      setLoadingCustomers(true);
      try {
        const res = await hierarchyService.getCustomersReport({
          user_id: activeManagerNode.id,
          page: customersPage,
          limit: LIST_PAGE_SIZE,
        });
        if (!cancelled && res.success && res.data) {
          setCustomersList(res.data.data || []);
          setCustomersTotal(Number((res.data as any).pagination?.total ?? (res.data.data || []).length));
        }
      } catch {
        if (!cancelled) { setCustomersList([]); setCustomersTotal(0); }
      } finally {
        if (!cancelled) setLoadingCustomers(false);
      }
    };
    fetchCusts();
    return () => { cancelled = true; };
  }, [activeManagerNode, selectedShopId, activeTab, customersPage]);

  // Fetch Shop Detail whenever selectedShopId changes
  useEffect(() => {
    if (!selectedShopId) {
      setShopDetail(null);
      return;
    }
    let cancelled = false;
    const fetchShop = async () => {
      setLoadingShopDetail(true);
      try {
        const res = await hierarchyService.getShopDetail(selectedShopId);
        if (!cancelled && res.success && res.data?.shop) {
          setShopDetail(res.data.shop);
        }
      } catch {
        if (!cancelled) setShopDetail(null);
      } finally {
        if (!cancelled) setLoadingShopDetail(false);
      }
    };
    fetchShop();
    return () => { cancelled = true; };
  }, [selectedShopId]);

  // Fetch Shop Customers whenever selectedShopId changes and tab is 'customers'
  useEffect(() => {
    if (!selectedShopId || activeTab !== 'customers') return;
    let cancelled = false;
    const fetchShopCusts = async () => {
      setLoadingShopCustomers(true);
      try {
        const res = await hierarchyService.getCustomersReport({
          shop_id: selectedShopId,
          limit: 100,
        });
        if (!cancelled && res.success && res.data) {
          setShopCustomers(res.data.data || []);
        }
      } catch {
        if (!cancelled) setShopCustomers([]);
      } finally {
        if (!cancelled) setLoadingShopCustomers(false);
      }
    };
    fetchShopCusts();
    return () => { cancelled = true; };
  }, [selectedShopId, activeTab]);

  // Fetch Shop Coupons whenever selectedShopId changes and tab is 'coupons'
  useEffect(() => {
    if (!selectedShopId || activeTab !== 'coupons') return;
    let cancelled = false;
    const fetchCoupons = async () => {
      setLoadingCoupons(true);
      try {
        const res = await hierarchyService.getCouponsReport({
          shop_id: selectedShopId,
          limit: 100,
        });
        if (!cancelled && res.success && res.data) {
          setShopCoupons(res.data.data || []);
        }
      } catch {
        if (!cancelled) setShopCoupons([]);
      } finally {
        if (!cancelled) setLoadingCoupons(false);
      }
    };
    fetchCoupons();
    return () => { cancelled = true; };
  }, [selectedShopId, activeTab]);

  // Fetch Shop Invoices whenever selectedShopId changes and tab is 'invoices'
  useEffect(() => {
    if (!selectedShopId || activeTab !== 'invoices') return;
    let cancelled = false;
    const fetchInvoices = async () => {
      setLoadingInvoices(true);
      try {
        const res = await hierarchyService.getInvoicesReport({
          shop_id: selectedShopId,
          limit: 100,
        });
        if (!cancelled && res.success && res.data) {
          setShopInvoices(res.data.data || []);
        }
      } catch {
        if (!cancelled) setShopInvoices([]);
      } finally {
        if (!cancelled) setLoadingInvoices(false);
      }
    };
    fetchInvoices();
    return () => { cancelled = true; };
  }, [selectedShopId, activeTab]);

  // Fetch Customer Detail whenever selectedCustomerId changes
  useEffect(() => {
    if (!selectedCustomerId) {
      setCustomerDetail(null);
      return;
    }
    let cancelled = false;
    const fetchCust = async () => {
      setLoadingCustomerDetail(true);
      try {
        const res = await hierarchyService.getCustomerDetail(selectedCustomerId);
        if (!cancelled && res.success && res.data?.customer) {
          setCustomerDetail(res.data.customer);
        }
      } catch {
        if (!cancelled) setCustomerDetail(null);
      } finally {
        if (!cancelled) setLoadingCustomerDetail(false);
      }
    };
    fetchCust();
    return () => { cancelled = true; };
  }, [selectedCustomerId]);

  // Drill-down actions
  const handleSelectZsm = (node: HierarchyTreeNode) => {
    setSelectedZsm(node);
    setSelectedRsm(null);
    setSelectedAsm(null);
    setSelectedBsm(null);
    setSelectedShopId(null);
    setSelectedCustomerId(null);
    setActiveTab('overview');
    syncUrlParams({
      zsm: String(node.id),
      rsm: null,
      asm: null,
      bsm: null,
      shop: null,
      customer: null,
      tab: 'overview',
    });
  };

  const handleSelectRsm = (node: HierarchyTreeNode) => {
    setSelectedRsm(node);
    if (!selectedZsm) {
      const rZsm = findRootZsm(tree, node.id);
      if (rZsm) setSelectedZsm(rZsm);
    }
    setSelectedAsm(null);
    setSelectedBsm(null);
    setSelectedShopId(null);
    setSelectedCustomerId(null);
    setActiveTab('overview');
    syncUrlParams({
      rsm: String(node.id),
      asm: null,
      bsm: null,
      shop: null,
      customer: null,
      tab: 'overview',
    });
  };

  const handleSelectAsm = (node: HierarchyTreeNode) => {
    setSelectedAsm(node);
    let pRsm = selectedRsm;
    if (!pRsm && node.parent_id) {
      pRsm = findParentNode(tree, node.id);
      if (pRsm) setSelectedRsm(pRsm);
    }
    if (!selectedZsm) {
      const rZsm = findRootZsm(tree, node.id);
      if (rZsm) setSelectedZsm(rZsm);
    }
    setSelectedBsm(null);
    setSelectedShopId(null);
    setSelectedCustomerId(null);
    setActiveTab('overview');
    syncUrlParams({
      asm: String(node.id),
      bsm: null,
      shop: null,
      customer: null,
      tab: 'overview',
    });
  };

  const handleSelectBsm = (node: HierarchyTreeNode) => {
    setSelectedBsm(node);
    let pAsm = selectedAsm;
    if (!pAsm && node.parent_id) {
      pAsm = findParentNode(tree, node.id);
      if (pAsm) setSelectedAsm(pAsm);
    }
    if (!selectedRsm && pAsm?.parent_id) {
      const pRsm = findParentNode(tree, pAsm.id);
      if (pRsm) setSelectedRsm(pRsm);
    }
    if (!selectedZsm) {
      const rZsm = findRootZsm(tree, node.id);
      if (rZsm) setSelectedZsm(rZsm);
    }
    setSelectedShopId(null);
    setSelectedCustomerId(null);
    setActiveTab('overview');
    syncUrlParams({
      bsm: String(node.id),
      shop: null,
      customer: null,
      tab: 'overview',
    });
  };

  const handleSelectShop = (shopId: number) => {
    setSelectedShopId(shopId);
    setSelectedCustomerId(null);
    setShopDetail(null);
    setShopCustomers([]);
    setShopCoupons([]);
    setShopInvoices([]);
    setActiveTab('overview');
    syncUrlParams({
      shop: String(shopId),
      customer: null,
      tab: 'overview',
    });
  };

  const handleSelectCustomer = (customerId: number) => {
    setSelectedCustomerId(customerId);
    syncUrlParams({
      customer: String(customerId),
    });
  };

  // Back Navigation Action
  const handleBackOneLevel = () => {
    if (selectedCustomerId) {
      setSelectedCustomerId(null);
      syncUrlParams({ customer: null });
    } else if (selectedShopId) {
      setSelectedShopId(null);
      setShopDetail(null);
      setShopCustomers([]);
      setShopCoupons([]);
      setShopInvoices([]);
      syncUrlParams({ shop: null, tab: 'shops' });
    } else if (selectedBsm) {
      setSelectedBsm(null);
      syncUrlParams({ bsm: null, tab: 'bsm' });
    } else if (selectedAsm) {
      setSelectedAsm(null);
      syncUrlParams({ asm: null, tab: 'asm' });
    } else if (selectedRsm) {
      setSelectedRsm(null);
      syncUrlParams({ rsm: null, tab: 'rsm' });
    } else if (selectedZsm) {
      setSelectedZsm(null);
      syncUrlParams({ zsm: null, tab: 'overview' });
    }
  };

  const handleTabChange = (newTab: string) => {
    setActiveTab(newTab);
    syncUrlParams({ tab: newTab });
  };

  // Construct Breadcrumb items
  const breadcrumbItems: HierarchyCrumbItem[] = useMemo(() => {
    const items: HierarchyCrumbItem[] = [];

    // Root level item
    items.push({
      label: 'Corporate Hierarchy',
      onClick: () => {
        setSelectedZsm(null);
        setSelectedRsm(null);
        setSelectedAsm(null);
        setSelectedBsm(null);
        setSelectedShopId(null);
        setSelectedCustomerId(null);
        syncUrlParams({
          zsm: null,
          rsm: null,
          asm: null,
          bsm: null,
          shop: null,
          customer: null,
          tab: 'overview',
        });
      },
    });

    if (selectedZsm) {
      items.push({
        label: memberName(selectedZsm),
        role: 'ZSM',
        onClick: () => {
          setSelectedRsm(null);
          setSelectedAsm(null);
          setSelectedBsm(null);
          setSelectedShopId(null);
          setSelectedCustomerId(null);
          syncUrlParams({
            rsm: null,
            asm: null,
            bsm: null,
            shop: null,
            customer: null,
            tab: 'overview',
          });
        },
      });
    }

    if (selectedRsm) {
      items.push({
        label: memberName(selectedRsm),
        role: 'RSM',
        onClick: () => {
          setSelectedAsm(null);
          setSelectedBsm(null);
          setSelectedShopId(null);
          setSelectedCustomerId(null);
          syncUrlParams({
            asm: null,
            bsm: null,
            shop: null,
            customer: null,
            tab: 'overview',
          });
        },
      });
    }

    if (selectedAsm) {
      items.push({
        label: memberName(selectedAsm),
        role: 'ASM',
        onClick: () => {
          setSelectedBsm(null);
          setSelectedShopId(null);
          setSelectedCustomerId(null);
          syncUrlParams({
            bsm: null,
            shop: null,
            customer: null,
            tab: 'overview',
          });
        },
      });
    }

    if (selectedBsm) {
      items.push({
        label: memberName(selectedBsm),
        role: 'BSM',
        onClick: () => {
          setSelectedShopId(null);
          setSelectedCustomerId(null);
          syncUrlParams({
            shop: null,
            customer: null,
            tab: 'overview',
          });
        },
      });
    }

    if (selectedShopId) {
      items.push({
        label: shopDetail?.shop_name ? `Shop: ${shopDetail.shop_name}` : `Shop #${selectedShopId}`,
        role: 'SHOP',
        onClick: () => {
          setSelectedCustomerId(null);
          syncUrlParams({ customer: null, tab: 'overview' });
        },
      });
    }

    if (selectedCustomerId) {
      items.push({
        label: customerDetail?.name ? `Customer: ${customerDetail.name}` : `Customer #${selectedCustomerId}`,
        role: 'CUSTOMER',
      });
    }

    return items;
  }, [
    selectedZsm,
    selectedRsm,
    selectedAsm,
    selectedBsm,
    selectedShopId,
    shopDetail,
    selectedCustomerId,
    customerDetail,
    syncUrlParams,
  ]);

  // Tier Hierarchy Levels for the visual indicator
  const hierarchyTiers = [
    { key: 'ADMIN', label: 'ADMIN' },
    { key: 'ZSM', label: 'Diamond' },
    { key: 'RSM', label: 'Platinum' },
    { key: 'ASM', label: 'Gold' },
    { key: 'BSM', label: 'Silver' },
    { key: 'SHOP', label: 'SHOP' },
    { key: 'CUSTOMER', label: 'CUSTOMER' },
  ];

  return (
    <div className="space-y-6 animate-fadeIn text-[#172033]">
      {/* ── Page Header ── */}
      <PageHeader
        title="Corporate Hierarchy"
        subtitle="Manage and explore the complete Diamond → Platinum → Gold → Silver → Shop → Customer organizational structure."
        badge={<Badge variant="primary">OFFICIAL HIERARCHY DIRECTORY</Badge>}
        actions={
          <Button
            variant="outline"
            size="sm"
            onClick={loadTreeData}
            isLoading={loadingTree}
            icon={<RefreshCw className="w-4 h-4" />}
          >
            Refresh Directory
          </Button>
        }
      />

      {/* ── Visual Hierarchy Level Indicator ── */}
      <div className="bg-white rounded-xl border border-[#DDE2E8] p-3 shadow-xs">
        <div className="flex items-center justify-between gap-1 overflow-x-auto text-xs py-1">
          {hierarchyTiers.map((tier, idx) => {
            const isActive =
              (tier.key === 'ADMIN' && currentLevel === 'ZSM_ROOT') ||
              tier.key === currentLevel;

            return (
              <React.Fragment key={tier.key}>
                <div
                  className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-bold tracking-wider transition-all shrink-0 ${
                    isActive
                      ? 'bg-[#0B1F3A] text-white shadow-xs'
                      : 'text-[#5F6878] bg-[#F7F8FA] hover:bg-[#EEF1F4]'
                  }`}
                >
                  <span
                    className={`w-2 h-2 rounded-full ${
                      isActive ? 'bg-[#C79A3B]' : 'bg-[#BAC2CB]'
                    }`}
                  />
                  <span>{tier.label}</span>
                </div>
                {idx < hierarchyTiers.length - 1 && (
                  <ChevronRight className="w-3.5 h-3.5 text-[#BAC2CB] shrink-0" />
                )}
              </React.Fragment>
            );
          })}
        </div>
      </div>

      {/* ── Interactive Breadcrumb Bar with Back Button ── */}
      <div className="flex items-center justify-between gap-3">
        <div className="flex-1">
          <HierarchyBreadcrumb items={breadcrumbItems} />
        </div>
        {currentLevel !== 'ZSM_ROOT' && (
          <Button
            variant="secondary"
            size="sm"
            onClick={handleBackOneLevel}
            icon={<ArrowLeft className="w-3.5 h-3.5" />}
            className="shrink-0 mb-4 bg-white border-[#DDE2E8] text-[#172033] hover:bg-[#F7F8FA]"
          >
            Back
          </Button>
        )}
      </div>

      {/* ── Error Banner ── */}
      {error && (
        <Alert
          type="error"
          title="Hierarchy Service Alert"
          action={
            <Button size="sm" variant="outline" onClick={loadTreeData}>
              Retry
            </Button>
          }
        >
          {error}
        </Alert>
      )}

      {/* ========================================================================= */}
      {/* LEVEL 1: ROOT ZSM MAIN TABLE                                              */}
      {/* ========================================================================= */}
      {currentLevel === 'ZSM_ROOT' && (
        <div className="space-y-4">
          {/* Search & Filter Card */}
          <Card className="p-4 bg-white border-[#DDE2E8] shadow-xs">
            <div className="flex flex-col sm:flex-row gap-3 items-center justify-between">
              <div className="relative w-full sm:w-80">
                <Search className="w-4 h-4 text-[#8E98A8] absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  placeholder="Search Diamond Manager by name, email, phone..."
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  className="w-full pl-9 pr-3 py-2 border border-[#DDE2E8] rounded-lg text-xs bg-white focus:outline-none focus:ring-2 focus:ring-[#1557B0]"
                />
              </div>
              <div className="flex items-center gap-2 w-full sm:w-auto">
                <Filter className="w-4 h-4 text-[#5F6878]" />
                <span className="text-xs text-[#5F6878] font-medium">Status:</span>
                <select
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value)}
                  className="text-xs border border-[#DDE2E8] rounded-lg px-2.5 py-2 bg-white text-[#172033] font-medium focus:outline-none focus:ring-2 focus:ring-[#1557B0]"
                >
                  <option value="All">All Statuses</option>
                  <option value="Active">Active</option>
                  <option value="Inactive">Inactive</option>
                  <option value="Suspended">Suspended</option>
                </select>
              </div>
            </div>
          </Card>

          {/* ZSM List Table */}
          <Card className="overflow-hidden border-[#DDE2E8] shadow-xs">
            <div className="p-4 border-b border-[#EEF1F4] flex flex-wrap items-center justify-between gap-3 bg-[#F7F8FA]">
              <div className="flex items-center gap-2">
                <Briefcase className="w-4 h-4 text-[#1557B0]" />
                <h3 className="font-bold text-sm text-[#0B1F3A]">
                  Diamond Managers
                </h3>
                <Badge variant="neutral" size="sm">
                  {filteredZsms.length} Total
                </Badge>
              </div>
              <div className="flex items-center gap-3">
                <AdminExcelExportButton
                  onClick={handleExportZsmsExcel}
                  loading={exportingZsms}
                  disabled={loadingTree || filteredZsms.length === 0}
                  totalCount={filteredZsms.length}
                  size="sm"
                />
                <span className="text-xs text-[#5F6878] hidden sm:inline">
                  Click <strong className="text-[#0B1F3A]">View</strong> to drill down into downline managers, shops, and customers
                </span>
              </div>
            </div>

            {loadingTree ? (
              <div className="p-8 space-y-3">
                <Skeleton className="h-10 w-full rounded-lg" />
                <Skeleton className="h-10 w-full rounded-lg" />
                <Skeleton className="h-10 w-full rounded-lg" />
              </div>
            ) : filteredZsms.length === 0 ? (
              <div className="p-12 text-center">
                <EmptyState
                  title="No Diamond Managers Found"
                  description="No Diamond Managers match the selected search criteria or filter."
                />
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-[#F7F8FA] text-[#5F6878] uppercase text-[11px] font-bold tracking-wider border-b border-[#DDE2E8]">
                    <tr>
                      <th className="py-3 px-4">Diamond Manager</th>
                      <th className="py-3 px-4">Email</th>
                      <th className="py-3 px-4">Phone</th>
                      <th className="py-3 px-4 text-center">Status</th>
                      <th className="py-3 px-4 text-center">Platinum</th>
                      <th className="py-3 px-4 text-center">Gold</th>
                      <th className="py-3 px-4 text-center">Silver</th>
                      <th className="py-3 px-4 text-center">Shops</th>
                      <th className="py-3 px-4 text-center">Customers</th>
                      <th className="py-3 px-4 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#EEF1F4]">
                    {filteredZsms.map((zsm) => {
                      const stats = zsmStatsMap[zsm.id] || countSubtreeRoles(zsm);
                      return (
                        <tr
                          key={zsm.id}
                          className="hover:bg-[#F7F8FA]/80 transition-colors group cursor-pointer"
                          onClick={() => handleSelectZsm(zsm)}
                        >
                          <td className="py-3.5 px-4 font-bold text-[#0B1F3A] flex items-center gap-2">
                            <div className="w-7 h-7 rounded-lg bg-[#0B1F3A]/10 text-[#0B1F3A] flex items-center justify-center font-extrabold text-xs select-none">
                              {getHierarchyShortLabel(zsm.role || 'ZSM')}
                            </div>
                            <span>{zsm.name}</span>
                          </td>
                          <td className="py-3.5 px-4 text-[#5F6878]">
                            {zsm.email || '—'}
                          </td>
                          <td className="py-3.5 px-4 text-[#5F6878]">
                            {zsm.phone || '—'}
                          </td>
                          <td className="py-3.5 px-4 text-center">
                            <StatusBadge status={zsm.status} />
                          </td>
                          <td className="py-3.5 px-4 text-center font-semibold text-[#172033]">
                            {stats.rsms ?? 0}
                          </td>
                          <td className="py-3.5 px-4 text-center font-semibold text-[#172033]">
                            {stats.asms ?? 0}
                          </td>
                          <td className="py-3.5 px-4 text-center font-semibold text-[#172033]">
                            {stats.bsms ?? 0}
                          </td>
                          <td className="py-3.5 px-4 text-center font-bold text-[#1557B0]">
                            {'shops' in stats ? stats.shops : '—'}
                          </td>
                          <td className="py-3.5 px-4 text-center font-bold text-[#C79A3B]">
                            {'customers' in stats ? stats.customers : '—'}
                          </td>
                          <td className="py-3.5 px-4 text-right">
                            <Button
                              size="sm"
                              variant="primary"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleSelectZsm(zsm);
                              }}
                              icon={<ChevronRight className="w-3.5 h-3.5" />}
                              iconPosition="right"
                            >
                              View
                            </Button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </div>
      )}

      {/* ========================================================================= */}
      {/* LEVEL 2–5: SELECTED MANAGER PANEL (ZSM, RSM, ASM, BSM)                    */}
      {/* ========================================================================= */}
      {(currentLevel === 'ZSM' ||
        currentLevel === 'RSM' ||
        currentLevel === 'ASM' ||
        currentLevel === 'BSM') &&
        activeManagerNode && (
          <div className="space-y-6">
            {/* Top Manager Card */}
            <Card className="p-6 bg-white border-[#DDE2E8] shadow-xs space-y-6">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-[#EEF1F4] pb-5">
                <div className="flex items-center gap-4">
                  <div className="w-14 h-14 rounded-2xl bg-[#0B1F3A] text-white flex items-center justify-center text-xl font-black shadow-md border border-[#162B4D] select-none">
                    {getHierarchyShortLabel(activeManagerNode.role)}
                  </div>
                  <div>
                    <div className="flex items-center gap-2.5">
                      <h2 className="text-xl font-extrabold text-[#0B1F3A]" data-testid="member-title">
                        {memberName(activeManagerNode)}
                      </h2>
                      <Badge variant="primary" size="sm" className="font-bold">
                        {getHierarchyShortLabel(activeManagerNode.role)}
                      </Badge>
                      <StatusBadge status={activeManagerNode.status} />
                    </div>
                    <div className="flex items-center gap-4 text-xs text-[#5F6878] mt-1.5 flex-wrap">
                      {activeManagerNode.email && (
                        <span className="flex items-center gap-1">
                          <Mail className="w-3.5 h-3.5 text-[#1557B0]" />
                          {activeManagerNode.email}
                        </span>
                      )}
                      {activeManagerNode.phone && (
                        <span className="flex items-center gap-1">
                          <Phone className="w-3.5 h-3.5 text-[#1557B0]" />
                          {activeManagerNode.phone}
                        </span>
                      )}
                      <span className="flex items-center gap-1">
                        <Calendar className="w-3.5 h-3.5 text-[#5F6878]" />
                        Created: {formatISTDate(activeManagerNode.created_at)}
                      </span>
                    </div>
                  </div>
                </div>

                {/* Parent Chain Indicator */}
                <div className="text-right text-xs bg-[#F7F8FA] p-2.5 rounded-lg border border-[#DDE2E8]">
                  <span className="text-[#5F6878] block text-[11px] uppercase font-semibold">Hierarchy Scope</span>
                  <span className="font-bold text-[#0B1F3A]">
                    {[selectedZsm, selectedRsm, selectedAsm, selectedBsm]
                      .filter((n): n is HierarchyTreeNode => !!n)
                      .map(memberName)
                      .join(' → ')}
                  </span>
                </div>
              </div>

              {/* KPI Cards Grid */}
              <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-6 gap-3">
                {activeManagerNode.role === 'ZSM' && (
                  <div className="p-3.5 rounded-xl bg-[#F7F8FA] border border-[#DDE2E8]">
                    <span className="text-[11px] font-bold uppercase tracking-wider text-[#5F6878] block">Platinum Managers</span>
                    <span className="text-2xl font-black text-[#0B1F3A]">
                      {rsmDescendants.length}
                    </span>
                  </div>
                )}

                {(activeManagerNode.role === 'ZSM' || activeManagerNode.role === 'RSM') && (
                  <div className="p-3.5 rounded-xl bg-[#F7F8FA] border border-[#DDE2E8]">
                    <span className="text-[11px] font-bold uppercase tracking-wider text-[#5F6878] block">Gold Managers</span>
                    <span className="text-2xl font-black text-[#0B1F3A]">
                      {asmDescendants.length}
                    </span>
                  </div>
                )}

                {(activeManagerNode.role === 'ZSM' ||
                  activeManagerNode.role === 'RSM' ||
                  activeManagerNode.role === 'ASM') && (
                  <div className="p-3.5 rounded-xl bg-[#F7F8FA] border border-[#DDE2E8]">
                    <span className="text-[11px] font-bold uppercase tracking-wider text-[#5F6878] block">Silver Managers</span>
                    <span className="text-2xl font-black text-[#0B1F3A]">
                      {bsmDescendants.length}
                    </span>
                  </div>
                )}

                <div className="p-3.5 rounded-xl bg-[#F7F8FA] border border-[#DDE2E8]">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-[#5F6878] block">Shops</span>
                  <span className="text-2xl font-black text-[#1557B0]">
                    {managerOverview?.shops?.total ?? 0}
                  </span>
                </div>

                <div className="p-3.5 rounded-xl bg-[#F7F8FA] border border-[#DDE2E8]">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-[#5F6878] block">Customers</span>
                  <span className="text-2xl font-black text-[#C79A3B]">
                    {managerOverview?.customers?.total ?? 0}
                  </span>
                </div>

                <div className="p-3.5 rounded-xl bg-[#F7F8FA] border border-[#DDE2E8]">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-[#5F6878] block">Coupons</span>
                  <span className="text-2xl font-black text-[#172033]">
                    {managerOverview?.coupons?.total ?? 0}
                  </span>
                </div>
              </div>
            </Card>

            {/* Navigation Tabs */}
            <div className="border-b border-[#DDE2E8] flex gap-2 overflow-x-auto">
              {managerDetailTabs.map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => handleTabChange(tab.id)}
                  className={`py-2.5 px-4 font-bold text-xs sm:text-sm border-b-2 whitespace-nowrap transition-all cursor-pointer ${
                    activeTab === tab.id
                      ? 'border-[#1557B0] text-[#1557B0] bg-white'
                      : 'border-transparent text-[#5F6878] hover:text-[#0B1F3A]'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            {/* TAB CONTENT: OVERVIEW */}
            {activeTab === 'overview' && (
              <Card className="p-6 bg-white border-[#DDE2E8] shadow-xs space-y-4">
                <h3 className="font-bold text-base text-[#0B1F3A]">
                  Operational Territory Performance Summary
                </h3>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
                  <div className="p-4 rounded-xl border border-[#DDE2E8] bg-[#F7F8FA] space-y-2">
                    <span className="font-bold text-[#0B1F3A] uppercase tracking-wider block">Shop Breakdown</span>
                    <div className="flex justify-between">
                      <span className="text-[#5F6878]">Approved / Active:</span>
                      <strong className="text-green-700">{managerOverview?.shops?.active ?? 0}</strong>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-[#5F6878]">Pending Onboarding:</span>
                      <strong className="text-amber-700">{managerOverview?.shops?.pending ?? 0}</strong>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-[#5F6878]">Inactive / Suspended:</span>
                      <strong className="text-red-700">{managerOverview?.shops?.inactive ?? 0}</strong>
                    </div>
                  </div>

                  <div className="p-4 rounded-xl border border-[#DDE2E8] bg-[#F7F8FA] space-y-2">
                    <span className="font-bold text-[#0B1F3A] uppercase tracking-wider block">Coupon Distribution</span>
                    <div className="flex justify-between">
                      <span className="text-[#5F6878]">Assigned to Consumers:</span>
                      <strong className="text-[#1557B0]">{managerOverview?.coupons?.assigned ?? 0}</strong>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-[#5F6878]">Available at Shops:</span>
                      <strong className="text-[#172033]">{managerOverview?.coupons?.available ?? 0}</strong>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-[#5F6878]">Prize Winners:</span>
                      <strong className="text-[#C79A3B]">{managerOverview?.coupons?.winners ?? 0}</strong>
                    </div>
                  </div>
                </div>
              </Card>
            )}

            {/* TAB CONTENT: SUBORDINATE MANAGERS TABLE (DIAMOND, PLATINUM, GOLD, OR SILVER) */}
            {['zsm', 'rsm', 'asm', 'bsm'].includes(activeTab) && (
              <Card className="overflow-hidden border-[#DDE2E8] shadow-xs">
                {(() => {
                  const currentList =
                    activeTab === 'zsm'
                      ? zsmDescendants
                      : activeTab === 'rsm'
                      ? rsmDescendants
                      : activeTab === 'asm'
                      ? asmDescendants
                      : bsmDescendants;

                  const targetRoleLabel =
                    activeTab === 'zsm'
                      ? 'Diamond Managers'
                      : activeTab === 'rsm'
                      ? 'Platinum Managers'
                      : activeTab === 'asm'
                      ? 'Gold Managers'
                      : 'Silver Managers';

                  return (
                    <>
                      <div className="p-4 border-b border-[#EEF1F4] bg-[#F7F8FA] flex items-center justify-between">
                        <span className="font-bold text-sm text-[#0B1F3A]">
                          {targetRoleLabel} in {activeManagerNode.name}'s Hierarchy
                        </span>
                        <div className="flex items-center gap-3">
                          <span className="text-xs text-[#5F6878]">
                            {currentList.length} {targetRoleLabel}
                          </span>
                          {activeTab === 'bsm' && activeManagerNode.role === 'ASM' && (
                            <Button
                              variant="primary"
                              size="sm"
                              onClick={() => setAddBsmModalOpen(true)}
                              className="flex items-center gap-1.5"
                            >
                              <UserPlus className="w-3.5 h-3.5" />
                              <span>Create {levelLabel('BSM')}</span>
                            </Button>
                          )}
                        </div>
                      </div>

                      {currentList.length === 0 ? (
                        <div className="p-12 text-center">
                          <EmptyState
                            title={`No ${targetRoleLabel} Found`}
                            description={`There are currently no ${targetRoleLabel.toLowerCase()} assigned under this operational territory.`}
                            actionLabel={activeTab === 'bsm' && activeManagerNode.role === 'ASM' ? `Create ${levelLabel('BSM')}` : undefined}
                            onAction={activeTab === 'bsm' && activeManagerNode.role === 'ASM' ? () => setAddBsmModalOpen(true) : undefined}
                          />
                        </div>
                      ) : (
                        <div className="overflow-x-auto">
                          <table className="w-full text-left text-xs">
                            <thead className="bg-[#F7F8FA] text-[#5F6878] uppercase text-[11px] font-bold tracking-wider border-b border-[#DDE2E8]">
                              <tr>
                                <th className="py-3 px-4">Officer Name</th>
                                <th className="py-3 px-4">Direct Senior</th>
                                <th className="py-3 px-4">Email</th>
                                <th className="py-3 px-4">Phone</th>
                                <th className="py-3 px-4 text-center">Status</th>
                                <th className="py-3 px-4 text-center">
                                  {activeTab === 'bsm' ? 'Assigned Shops' : 'Direct Subordinates'}
                                </th>
                                <th className="py-3 px-4 text-right">Actions</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-[#EEF1F4]">
                              {currentList.map((child) => {
                                const seniorName = child.parent_id
                                  ? findNode(tree, child.parent_id)?.name || 'Direct'
                                  : 'Direct';

                                return (
                                  <tr
                                    key={child.id}
                                    className="hover:bg-[#F7F8FA]/80 transition-colors group cursor-pointer"
                                    onClick={() => {
                                      if (child.role === 'ZSM') handleSelectZsm(child);
                                      else if (child.role === 'RSM') handleSelectRsm(child);
                                      else if (child.role === 'ASM') handleSelectAsm(child);
                                      else if (child.role === 'BSM') handleSelectBsm(child);
                                    }}
                                  >
                                    <td className="py-3.5 px-4 font-bold text-[#0B1F3A]">
                                      <div className="flex items-center gap-2">
                                        <Badge variant="primary" size="sm">
                                          {getHierarchyRoleLabel(child.role)}
                                        </Badge>
                                        <span>{child.name}</span>
                                      </div>
                                      <span className="text-[10px] text-[#8E98A8] block pl-1">
                                        ID: #{child.id}
                                      </span>
                                    </td>
                                    <td className="py-3.5 px-4 text-[#5F6878] font-medium">
                                      {seniorName}
                                    </td>
                                    <td className="py-3.5 px-4 text-[#5F6878]">{child.email || '—'}</td>
                                    <td className="py-3.5 px-4 text-[#5F6878]">{child.phone || '—'}</td>
                                    <td className="py-3.5 px-4 text-center">
                                      <StatusBadge status={child.status} />
                                    </td>
                                    <td className="py-3.5 px-4 text-center font-semibold text-[#172033]">
                                      {child.role === 'BSM'
                                        ? `${child.children?.filter((c) => c.role === 'SHOP').length ?? child.children?.length ?? 0} Shops`
                                        : child.children?.length || 0}
                                    </td>
                                    <td className="py-3.5 px-4 text-right">
                                      <Button
                                        size="sm"
                                        variant="primary"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          if (child.role === 'ZSM') handleSelectZsm(child);
                                          else if (child.role === 'RSM') handleSelectRsm(child);
                                          else if (child.role === 'ASM') handleSelectAsm(child);
                                          else if (child.role === 'BSM') handleSelectBsm(child);
                                        }}
                                        icon={<ChevronRight className="w-3.5 h-3.5" />}
                                        iconPosition="right"
                                      >
                                        View {getHierarchyRoleLabel(child.role)}
                                      </Button>
                                    </td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </>
                  );
                })()}
              </Card>
            )}

            {/* TAB CONTENT: SHOPS TABLE */}
            {activeTab === 'shops' && (
              <Card className="overflow-hidden border-[#DDE2E8] shadow-xs">
                <div className="p-4 border-b border-[#EEF1F4] bg-[#F7F8FA] flex items-center justify-between">
                  <span className="font-bold text-sm text-[#0B1F3A]">
                    Retail Shops in {memberName(activeManagerNode)}'s Hierarchy
                  </span>
                  <ListPager
                    testId="shops-pager"
                    unit="Shops"
                    page={shopsPage}
                    shown={shopsList.length}
                    total={shopsTotal}
                    onPage={setShopsPage}
                  />
                </div>

                {loadingShops ? (
                  <div className="p-8 space-y-3">
                    <Skeleton className="h-10 w-full rounded-lg" />
                    <Skeleton className="h-10 w-full rounded-lg" />
                  </div>
                ) : shopsList.length === 0 ? (
                  <div className="p-12 text-center">
                    <EmptyState
                      title="No Shops Found"
                      description="No retail shops have been assigned or registered under this operational territory."
                    />
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-[#F7F8FA] text-[#5F6878] uppercase text-[11px] font-bold tracking-wider border-b border-[#DDE2E8]">
                        <tr>
                          <th className="py-3 px-4">Shop Name</th>
                          <th className="py-3 px-4">Owner / Contact</th>
                          <th className="py-3 px-4">City / Location</th>
                          <th className="py-3 px-4">Assigned Silver</th>
                          <th className="py-3 px-4 text-center">Status</th>
                          <th className="py-3 px-4 text-center">Coupons</th>
                          <th className="py-3 px-4 text-center">Customers</th>
                          <th className="py-3 px-4 text-right">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#EEF1F4]">
                        {shopsList.map((shop) => (
                          <tr
                            key={shop.id}
                            className="hover:bg-[#F7F8FA]/80 transition-colors group cursor-pointer"
                            onClick={() => handleSelectShop(shop.id)}
                          >
                            <td className="py-3.5 px-4 font-bold text-[#0B1F3A]">
                              {shop.shop_name}
                            </td>
                            <td className="py-3.5 px-4 text-[#5F6878]">
                              <div className="font-semibold text-[#172033]">{shop.owner_name}</div>
                              <div className="text-[11px]">{shop.contact_no}</div>
                            </td>
                            <td className="py-3.5 px-4 text-[#5F6878]">
                              {shop.city || '—'}
                            </td>
                            <td className="py-3.5 px-4 font-medium text-[#1557B0]">
                              {shop.bsm_name || 'Unassigned'}
                            </td>
                            <td className="py-3.5 px-4 text-center">
                              <StatusBadge status={shop.status} />
                            </td>
                            <td className="py-3.5 px-4 text-center font-bold text-[#172033]">
                              {shop.coupon_count ?? 0}
                            </td>
                            <td className="py-3.5 px-4 text-center font-bold text-[#C79A3B]">
                              {shop.customer_count ?? 0}
                            </td>
                            <td className="py-3.5 px-4 text-right">
                              <Button
                                size="sm"
                                variant="primary"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleSelectShop(shop.id);
                                }}
                                icon={<ChevronRight className="w-3.5 h-3.5" />}
                                iconPosition="right"
                              >
                                View Shop
                              </Button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </Card>
            )}

            {/* TAB CONTENT: CUSTOMERS TABLE */}
            {activeTab === 'customers' && (
              <Card className="overflow-hidden border-[#DDE2E8] shadow-xs">
                <div className="p-4 border-b border-[#EEF1F4] bg-[#F7F8FA] flex items-center justify-between">
                  <span className="font-bold text-sm text-[#0B1F3A]">
                    Registered Consumers in {memberName(activeManagerNode)}'s Territory
                  </span>
                  <ListPager
                    testId="customers-pager"
                    unit="Customers"
                    page={customersPage}
                    shown={customersList.length}
                    total={customersTotal}
                    onPage={setCustomersPage}
                  />
                </div>

                {loadingCustomers ? (
                  <div className="p-8 space-y-3">
                    <Skeleton className="h-10 w-full rounded-lg" />
                    <Skeleton className="h-10 w-full rounded-lg" />
                  </div>
                ) : customersList.length === 0 ? (
                  <div className="p-12 text-center">
                    <EmptyState
                      title="No Customers Found"
                      description="No customer coupon assignments exist under this manager's assigned shops."
                    />
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-[#F7F8FA] text-[#5F6878] uppercase text-[11px] font-bold tracking-wider border-b border-[#DDE2E8]">
                        <tr>
                          <th className="py-3 px-4">Customer Name</th>
                          <th className="py-3 px-4">Mobile Number</th>
                          <th className="py-3 px-4">Loan Number(s)</th>
                          <th className="py-3 px-4">Associated Shops</th>
                          <th className="py-3 px-4">Assigned Silver</th>
                          <th className="py-3 px-4 text-center">Assigned to Customer</th>
                          <th className="py-3 px-4">Registered Date</th>
                          <th className="py-3 px-4 text-right">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#EEF1F4]">
                        {customersList.map((cust) => (
                          <tr
                            key={cust.id}
                            className="hover:bg-[#F7F8FA]/80 transition-colors group cursor-pointer"
                            onClick={() => handleSelectCustomer(cust.id)}
                          >
                            <td className="py-3.5 px-4 font-bold text-[#0B1F3A]">
                              {cust.name}
                            </td>
                            <td className="py-3.5 px-4 text-[#5F6878] font-mono">
                              {cust.mobile}
                            </td>
                            <td className="py-3.5 px-4 text-[#172033] font-mono">
                              {cust.loan_numbers || '—'}
                            </td>
                            <td className="py-3.5 px-4 text-[#172033] font-medium">
                              {cust.shop_names || '—'}
                            </td>
                            <td className="py-3.5 px-4 text-[#1557B0] font-medium">
                              {cust.bsm_names || '—'}
                            </td>
                            <td className="py-3.5 px-4 text-center font-bold text-[#1557B0]">
                              {cust.coupon_count ?? 0}
                            </td>
                            <td className="py-3.5 px-4 text-[#5F6878]">
                              {formatISTDate(cust.created_at)}
                            </td>
                            <td className="py-3.5 px-4 text-right">
                              <Button
                                size="sm"
                                variant="primary"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleSelectCustomer(cust.id);
                                }}
                                icon={<ChevronRight className="w-3.5 h-3.5" />}
                                iconPosition="right"
                              >
                                View Customer
                              </Button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </Card>
            )}
          </div>
        )}

      {/* ========================================================================= */}
      {/* LEVEL 6: SELECTED SHOP DETAIL PANEL                                       */}
      {/* ========================================================================= */}
      {currentLevel === 'SHOP' && selectedShopId && (
        <div className="space-y-6">
          <Card className="p-6 bg-white border-[#DDE2E8] shadow-xs space-y-6">
            {loadingShopDetail ? (
              <div className="space-y-4">
                <Skeleton className="h-8 w-64" />
                <Skeleton className="h-16 w-full" />
              </div>
            ) : shopDetail ? (
              <>
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-[#EEF1F4] pb-5">
                  <div className="flex items-center gap-4">
                    <div className="w-14 h-14 rounded-2xl bg-[#1557B0] text-white flex items-center justify-center text-xl font-black shadow-md">
                      <Store className="w-7 h-7" />
                    </div>
                    <div>
                      <div className="flex items-center gap-2.5">
                        <h2 className="text-xl font-extrabold text-[#0B1F3A]">
                          {shopDetail.shop_name}
                        </h2>
                        <StatusBadge status={shopDetail.status} />
                        <Badge variant="neutral" size="sm">
                          {shopDetail.payment_status || 'Paid'}
                        </Badge>
                      </div>
                      <div className="flex items-center gap-4 text-xs text-[#5F6878] mt-1.5 flex-wrap">
                        <span><strong>Owner:</strong> {shopDetail.owner_name}</span>
                        <span><strong>Contact:</strong> {shopDetail.contact_no}</span>
                        {shopDetail.email && <span><strong>Email:</strong> {shopDetail.email}</span>}
                        {shopDetail.city && <span><strong>Location:</strong> {shopDetail.city}</span>}
                      </div>
                    </div>
                  </div>

                  <div className="text-right text-xs bg-[#F7F8FA] p-3 rounded-lg border border-[#DDE2E8]">
                    <span className="text-[#5F6878] block text-[11px] uppercase font-semibold">Assigned Hierarchy</span>
                    <span className="font-bold text-[#0B1F3A]">Silver: {shopDetail.bsm_name || 'Unassigned'}</span>
                  </div>
                </div>

                {/* KPI Cards */}
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="p-4 rounded-xl bg-[#F7F8FA] border border-[#DDE2E8]">
                    <span className="text-xs font-bold uppercase tracking-wider text-[#5F6878] block">Assigned Customers</span>
                    <span className="text-2xl font-black text-[#C79A3B] mt-1 block">
                      {shopDetail.customers_count ?? 0}
                    </span>
                  </div>
                  <div className="p-4 rounded-xl bg-[#F7F8FA] border border-[#DDE2E8]">
                    <span className="text-xs font-bold uppercase tracking-wider text-[#5F6878] block">Total Coupons</span>
                    <span className="text-2xl font-black text-[#1557B0] mt-1 block">
                      {shopDetail.coupons?.total ?? 0}
                    </span>
                  </div>
                  <div className="p-4 rounded-xl bg-[#F7F8FA] border border-[#DDE2E8]">
                    <span className="text-xs font-bold uppercase tracking-wider text-[#5F6878] block">Invoices Generated</span>
                    <span className="text-2xl font-black text-[#0B1F3A] mt-1 block">
                      {shopDetail.invoices?.length ?? 0}
                    </span>
                  </div>
                </div>
              </>
            ) : (
              <EmptyState title="Shop Not Found" description="Could not load retail shop details." />
            )}
          </Card>

          {/* Shop Tabs */}
          <div className="border-b border-[#DDE2E8] flex gap-2">
            {['overview', 'customers', 'coupons', 'invoices'].map((tab) => (
              <button
                key={tab}
                type="button"
                onClick={() => handleTabChange(tab)}
                className={`py-2.5 px-4 font-bold text-xs sm:text-sm border-b-2 uppercase tracking-wider transition-all cursor-pointer ${
                  activeTab === tab
                    ? 'border-[#1557B0] text-[#1557B0] bg-white'
                    : 'border-transparent text-[#5F6878] hover:text-[#0B1F3A]'
                }`}
              >
                {tab}
              </button>
            ))}
          </div>

          {/* Tab: Overview */}
          {activeTab === 'overview' && shopDetail && (
            <Card className="p-6 bg-white border-[#DDE2E8] shadow-xs space-y-4">
              <h3 className="font-bold text-sm text-[#0B1F3A] uppercase tracking-wider">
                Registration & Billing Record
              </h3>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
                <div className="p-4 rounded-xl bg-[#F7F8FA] border border-[#DDE2E8] space-y-2">
                  <div className="flex justify-between">
                    <span className="text-[#5F6878]">Address:</span>
                    <strong className="text-[#172033]">{shopDetail.address || '—'}</strong>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-[#5F6878]">Event Base Fee:</span>
                    <strong className="text-[#172033]">₹{Number(shopDetail.event_fees || 0).toLocaleString('en-IN')}</strong>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-[#5F6878]">GST Amount:</span>
                    <strong className="text-[#172033]">₹{Number(shopDetail.gst_amount || 0).toLocaleString('en-IN')}</strong>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-[#5F6878]">Total Payable:</span>
                    <strong className="text-[#1557B0]">₹{Number(shopDetail.total_payable || 0).toLocaleString('en-IN')}</strong>
                  </div>
                </div>

                <div className="p-4 rounded-xl bg-[#F7F8FA] border border-[#DDE2E8] space-y-2">
                  <div className="flex justify-between">
                    <span className="text-[#5F6878]">Coupon Allocation:</span>
                    <strong className="text-[#172033]">{shopDetail.coupons?.total ?? 0} Allocated</strong>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-[#5F6878]">Assigned to Consumers:</span>
                    <strong className="text-green-700">{shopDetail.coupons?.assigned ?? 0}</strong>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-[#5F6878]">Available Coupons:</span>
                    <strong className="text-[#172033]">{shopDetail.coupons?.available ?? 0}</strong>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-[#5F6878]">Registration Date:</span>
                    <strong className="text-[#172033]">{formatISTDate(shopDetail.created_at)}</strong>
                  </div>
                </div>
              </div>
            </Card>
          )}

          {/* Tab: Customers */}
          {activeTab === 'customers' && (
            <Card className="overflow-hidden border-[#DDE2E8] shadow-xs">
              <div className="p-4 border-b border-[#EEF1F4] bg-[#F7F8FA] flex items-center justify-between">
                <span className="font-bold text-sm text-[#0B1F3A]">Customers Registered at this Shop</span>
                <span className="text-xs text-[#5F6878]">{shopCustomers.length} Customers</span>
              </div>
              {loadingShopCustomers ? (
                <div className="p-8 space-y-2">
                  <Skeleton className="h-8 w-full" />
                  <Skeleton className="h-8 w-full" />
                </div>
              ) : shopCustomers.length === 0 ? (
                <div className="p-12 text-center">
                  <EmptyState title="No Customers Found" description="This shop has not assigned coupons to any customers yet." />
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-[#F7F8FA] text-[#5F6878] uppercase text-[11px] font-bold tracking-wider border-b border-[#DDE2E8]">
                      <tr>
                        <th className="py-3 px-4">Customer Name</th>
                        <th className="py-3 px-4">Phone</th>
                        <th className="py-3 px-4">Loan Number(s)</th>
                        <th className="py-3 px-4 text-center">Coupons</th>
                        <th className="py-3 px-4">Assigned Date</th>
                        <th className="py-3 px-4 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#EEF1F4]">
                      {shopCustomers.map((cust) => (
                        <tr
                          key={cust.id}
                          className="hover:bg-[#F7F8FA] cursor-pointer transition-colors"
                          onClick={() => handleSelectCustomer(cust.id)}
                        >
                          <td className="py-3 px-4 font-bold text-[#0B1F3A]">{cust.name}</td>
                          <td className="py-3 px-4 text-[#5F6878] font-mono">{cust.mobile}</td>
                          <td className="py-3 px-4 text-[#172033] font-mono">{cust.loan_numbers || '—'}</td>
                          <td className="py-3 px-4 text-center font-bold text-[#1557B0]">{cust.coupon_count}</td>
                          <td className="py-3 px-4 text-[#5F6878]">{formatISTDate(cust.created_at)}</td>
                          <td className="py-3 px-4 text-right">
                            <Button
                              size="sm"
                              variant="primary"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleSelectCustomer(cust.id);
                              }}
                              icon={<ChevronRight className="w-3.5 h-3.5" />}
                              iconPosition="right"
                            >
                              View
                            </Button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Card>
          )}

          {/* Tab: Coupons */}
          {activeTab === 'coupons' && (
            <Card className="overflow-hidden border-[#DDE2E8] shadow-xs">
              <div className="p-4 border-b border-[#EEF1F4] bg-[#F7F8FA] flex items-center justify-between">
                <span className="font-bold text-sm text-[#0B1F3A]">Coupon Inventory for this Shop</span>
                <span className="text-xs text-[#5F6878]">{shopCoupons.length} Loaded</span>
              </div>
              {loadingCoupons ? (
                <div className="p-8 space-y-2">
                  <Skeleton className="h-8 w-full" />
                  <Skeleton className="h-8 w-full" />
                </div>
              ) : shopCoupons.length === 0 ? (
                <div className="p-12 text-center">
                  <EmptyState title="No Coupons Found" description="No coupons have been allocated to this shop." />
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-[#F7F8FA] text-[#5F6878] uppercase text-[11px] font-bold tracking-wider border-b border-[#DDE2E8]">
                      <tr>
                        <th className="py-3 px-4">Serial Number</th>
                        <th className="py-3 px-4 text-center">Status</th>
                        <th className="py-3 px-4">Customer Name</th>
                        <th className="py-3 px-4">Customer Mobile</th>
                        <th className="py-3 px-4">Loan Number</th>
                        <th className="py-3 px-4 text-center">Winner?</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#EEF1F4]">
                      {shopCoupons.map((c) => (
                        <tr key={c.id} className="hover:bg-[#F7F8FA] transition-colors">
                          <td className="py-3 px-4 font-mono font-bold text-[#1557B0]">{c.serial_no}</td>
                          <td className="py-3 px-4 text-center">
                            <StatusBadge status={c.status} />
                          </td>
                          <td className="py-3 px-4 font-medium text-[#172033]">{c.customer?.name || '—'}</td>
                          <td className="py-3 px-4 text-[#5F6878] font-mono">{c.customer?.mobile || '—'}</td>
                          <td className="py-3 px-4 text-[#172033] font-mono">{c.customer?.loan_number || c.loan_number || '—'}</td>
                          <td className="py-3 px-4 text-center">
                            {c.is_winner ? (
                              <Badge variant="accent" size="sm">WINNER</Badge>
                            ) : (
                              <span className="text-[#8E98A8]">—</span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Card>
          )}

          {/* Tab: Invoices */}
          {activeTab === 'invoices' && (
            <Card className="overflow-hidden border-[#DDE2E8] shadow-xs">
              <div className="p-4 border-b border-[#EEF1F4] bg-[#F7F8FA] flex items-center justify-between">
                <span className="font-bold text-sm text-[#0B1F3A]">Billing Invoices for this Shop</span>
                <span className="text-xs text-[#5F6878]">{shopInvoices.length} Invoices</span>
              </div>
              {loadingInvoices ? (
                <div className="p-8 space-y-2">
                  <Skeleton className="h-8 w-full" />
                </div>
              ) : shopInvoices.length === 0 ? (
                <div className="p-12 text-center">
                  <EmptyState title="No Invoices Found" description="No invoices exist for this shop." />
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-[#F7F8FA] text-[#5F6878] uppercase text-[11px] font-bold tracking-wider border-b border-[#DDE2E8]">
                      <tr>
                        <th className="py-3 px-4">Invoice No</th>
                        <th className="py-3 px-4">Date</th>
                        <th className="py-3 px-4 text-center">Coupons Qty</th>
                        <th className="py-3 px-4 text-right">Grand Total</th>
                        <th className="py-3 px-4 text-right">Paid</th>
                        <th className="py-3 px-4 text-right">Balance</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#EEF1F4]">
                      {shopInvoices.map((inv) => (
                        <tr key={inv.id} className="hover:bg-[#F7F8FA] transition-colors">
                          <td className="py-3 px-4 font-mono font-bold text-[#1557B0]">{inv.invoice_no}</td>
                          <td className="py-3 px-4 text-[#5F6878]">{formatISTDate(inv.date)}</td>
                          <td className="py-3 px-4 text-center font-bold text-[#172033]">{inv.qty}</td>
                          <td className="py-3 px-4 text-right font-bold text-[#0B1F3A]">₹{Number(inv.grand_total || 0).toLocaleString('en-IN')}</td>
                          <td className="py-3 px-4 text-right text-green-700 font-semibold">₹{Number(inv.paid || 0).toLocaleString('en-IN')}</td>
                          <td className="py-3 px-4 text-right text-red-600 font-semibold">₹{Number(inv.balance || 0).toLocaleString('en-IN')}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Card>
          )}
        </div>
      )}

      {/* ========================================================================= */}
      {/* LEVEL 7: SELECTED CUSTOMER DETAIL PANEL                                   */}
      {/* ========================================================================= */}
      {currentLevel === 'CUSTOMER' && selectedCustomerId && (
        <div className="space-y-6">
          <Card className="p-6 bg-white border-[#DDE2E8] shadow-xs space-y-6">
            {loadingCustomerDetail ? (
              <div className="space-y-4">
                <Skeleton className="h-8 w-64" />
                <Skeleton className="h-16 w-full" />
              </div>
            ) : customerDetail ? (
              <>
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-[#EEF1F4] pb-5">
                  <div className="flex items-center gap-4">
                    <div className="w-14 h-14 rounded-2xl bg-[#C79A3B] text-[#071426] flex items-center justify-center text-xl font-black shadow-md">
                      <Users className="w-7 h-7" />
                    </div>
                    <div>
                      <div className="flex items-center gap-2.5">
                        <h2 className="text-xl font-extrabold text-[#0B1F3A]">
                          {customerDetail.name}
                        </h2>
                        <Badge variant="primary" size="sm">
                          Consumer Record
                        </Badge>
                        {customerDetail.is_disqualified ? (
                          <Badge variant="danger" size="sm">Disqualified</Badge>
                        ) : (
                          <Badge variant="success" size="sm">Active</Badge>
                        )}
                      </div>
                      <div className="flex items-center gap-4 text-xs text-[#5F6878] mt-1.5 flex-wrap">
                        <span className="font-mono"><strong>Mobile:</strong> {customerDetail.mobile}</span>
                        <span><strong>Registered:</strong> {formatISTDate(customerDetail.created_at)}</span>
                        <span><strong>Coupons Owned:</strong> <strong className="text-[#1557B0]">{customerDetail.total_coupons}</strong></span>
                      </div>
                    </div>
                  </div>
                </div>

                {/* Coupons Table */}
                <div className="space-y-3">
                  <h3 className="font-bold text-sm text-[#0B1F3A] uppercase tracking-wider">
                    Assigned Coupons & Draw Eligibility
                  </h3>
                  {(!customerDetail.coupons || customerDetail.coupons.length === 0) ? (
                    <div className="p-8 text-center bg-[#F7F8FA] rounded-xl border border-[#DDE2E8]">
                      <span className="text-xs text-[#5F6878]">No coupons found for this customer in this territory.</span>
                    </div>
                  ) : (
                    <div className="overflow-x-auto border border-[#DDE2E8] rounded-xl">
                      <table className="w-full text-left text-xs">
                        <thead className="bg-[#F7F8FA] text-[#5F6878] uppercase text-[11px] font-bold tracking-wider border-b border-[#DDE2E8]">
                          <tr>
                            <th className="py-3 px-4">Coupon Serial</th>
                            <th className="py-3 px-4">Loan Number</th>
                            <th className="py-3 px-4 text-center">Status</th>
                            <th className="py-3 px-4">Purchased From (Shop)</th>
                            <th className="py-3 px-4">Assigned Date</th>
                            <th className="py-3 px-4 text-center">Draw Winner?</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#EEF1F4]">
                          {customerDetail.coupons.map((c: any) => (
                            <tr key={c.coupon_id} className="hover:bg-[#F7F8FA] transition-colors">
                              <td className="py-3 px-4 font-mono font-bold text-[#1557B0]">
                                {c.serial_no}
                              </td>
                              <td className="py-3 px-4 font-mono text-[#172033]">
                                {c.loan_number || '—'}
                              </td>
                              <td className="py-3 px-4 text-center">
                                <StatusBadge status={c.status} />
                              </td>
                              <td className="py-3 px-4 font-medium text-[#172033]">
                                {c.shop_name}
                              </td>
                              <td className="py-3 px-4 text-[#5F6878]">
                                {formatISTDate(c.assigned_at)}
                              </td>
                              <td className="py-3 px-4 text-center">
                                {c.is_winner ? (
                                  <Badge variant="accent" size="sm">WINNER</Badge>
                                ) : (
                                  <span className="text-[#8E98A8]">Eligible</span>
                                )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              </>
            ) : (
              <EmptyState title="Customer Not Found" description="Could not load consumer details." />
            )}
          </Card>
        </div>
      )}

      {/* Create BSM Modal */}
      {activeManagerNode && activeManagerNode.role === 'ASM' && (
        <AddChildUserModal
          isOpen={addBsmModalOpen}
          onClose={() => setAddBsmModalOpen(false)}
          onSuccess={() => {
            setAddBsmModalOpen(false);
            loadTreeData();
          }}
          parentRole="ASM"
          parentName={activeManagerNode.name}
          parentUserId={activeManagerNode.id}
          zsmId={
            activeManagerNode.path
              ? Number(activeManagerNode.path.split('/').filter(Boolean)[0])
              : findRootZsm(tree, activeManagerNode.id)?.id || undefined
          }
        />
      )}
    </div>
  );
};

/** "1–50 of 312 Shops" with Prev / Next (server-side pages). */
const ListPager: React.FC<{
  testId: string;
  unit: string;
  page: number;
  shown: number;
  total: number;
  onPage: (p: number) => void;
}> = ({ testId, unit, page, shown, total, onPage }) => {
  const from = total === 0 ? 0 : (page - 1) * LIST_PAGE_SIZE + 1;
  const to = (page - 1) * LIST_PAGE_SIZE + shown;
  const pages = Math.max(1, Math.ceil(total / LIST_PAGE_SIZE));
  return (
    <span className="flex items-center gap-2 text-xs text-[#5F6878]" data-testid={testId} data-total={total}>
      <span>{from}–{to} of {total.toLocaleString('en-IN')} {unit}</span>
      <button type="button" className="px-2 py-0.5 rounded border border-[#DDE2E8] disabled:opacity-40 cursor-pointer disabled:cursor-default"
        disabled={page <= 1} onClick={() => onPage(page - 1)} aria-label="Previous page">‹</button>
      <button type="button" className="px-2 py-0.5 rounded border border-[#DDE2E8] disabled:opacity-40 cursor-pointer disabled:cursor-default"
        disabled={page >= pages} onClick={() => onPage(page + 1)} aria-label="Next page">›</button>
    </span>
  );
};

export default HierarchyTreePage;
