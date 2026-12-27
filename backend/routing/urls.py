from django.urls import path

from routing.views import AnalyzeRoutesView, GeocodeView, HealthView, ReverseGeocodeView

urlpatterns = [
    path("health", HealthView.as_view(), name="health"),
    path("geocode", GeocodeView.as_view(), name="geocode"),
    path("reverse-geocode", ReverseGeocodeView.as_view(), name="reverse-geocode"),
    path("routes/analyze", AnalyzeRoutesView.as_view(), name="analyze-routes"),
]
