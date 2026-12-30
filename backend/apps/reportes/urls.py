from django.urls import path
from apps.reportes.views import (
    CostoVentasAnualView, CostoVentasView, DashboardGraficosView, Formato131ExcelView, Formato131View, KardexExcelExportView,
    KardexReportView, PilotoComparadorView, RegistroComercialView, SireConciliacionView,
)

urlpatterns = [
    path('kardex/', KardexReportView.as_view(), name='kardex-report'),
    path('kardex/excel/', KardexExcelExportView.as_view(), name='kardex-excel-export'),
    path('formato-13-1/', Formato131View.as_view(), name='formato-131'),
    path('formato-13-1/excel/', Formato131ExcelView.as_view(), name='formato-131-excel'),
    path('registro-ventas/', RegistroComercialView.as_view(clase='VENTA'), name='registro-ventas'),
    path('registro-ventas/excel/', RegistroComercialView.as_view(clase='VENTA', excel=True), name='registro-ventas-excel'),
    path('registro-compras/', RegistroComercialView.as_view(clase='COMPRA'), name='registro-compras'),
    path('registro-compras/excel/', RegistroComercialView.as_view(clase='COMPRA', excel=True), name='registro-compras-excel'),
    path('costo-ventas/', CostoVentasView.as_view(), name='costo-ventas'),
    path('costo-ventas/anual/', CostoVentasAnualView.as_view(), name='costo-ventas-anual'),
    path('dashboard-graficos/', DashboardGraficosView.as_view(), name='dashboard-graficos'),
    path('piloto-comparador/', PilotoComparadorView.as_view(), name='piloto-comparador'),
    path('sire/conciliar/', SireConciliacionView.as_view(), name='sire-conciliar'),
    path('sire/conciliar/excel/', SireConciliacionView.as_view(excel=True), name='sire-conciliar-excel'),
]
